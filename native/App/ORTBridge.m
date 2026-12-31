#import "ORTBridge.h"
#import <onnxruntime/onnxruntime_c_api.h>
NSString *axforgeORTVersion(void) {
    return [NSString stringWithUTF8String:OrtGetApiBase()->GetVersionString()];
}

#import <mach/mach.h>
#import <os/proc.h>
#import <time.h>
#import <math.h>
#import <CommonCrypto/CommonDigest.h>

typedef struct {
    const OrtApi *api;
    OrtEnv *env;
    OrtSessionOptions *options;
    OrtSession *session;
    OrtAllocator *allocator;
} Runtime;

static BOOL Check(const OrtApi *api, OrtStatus *status, NSString *stage,
                  NSString *__strong *error) {
    if (!status) return YES;
    *error = [NSString stringWithFormat:@"%@: ORT %d: %s", stage,
              (int)api->GetErrorCode(status), api->GetErrorMessage(status)];
    api->ReleaseStatus(status);
    return NO;
}

static double Now(void) {
    return (double)clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1e6;
}

static void Sample(NSMutableArray<NSString *> *log, NSString *stage, uint64_t *max) {
    task_vm_info_data_t info = {0};
    mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
    kern_return_t status = task_info(mach_task_self(), TASK_VM_INFO,
                                     (task_info_t)&info, &count);
    NSString *footprint = @"unavailable";
    if (status == KERN_SUCCESS && count >= TASK_VM_INFO_REV1_COUNT) {
        *max = MAX(*max, info.phys_footprint);
        footprint = [NSString stringWithFormat:@"%.2f MiB", info.phys_footprint / 1048576.0];
    }
    NSArray *thermal = @[@"nominal", @"fair", @"serious", @"critical"];
    NSInteger level = NSProcessInfo.processInfo.thermalState;
    NSString *temperature = level >= 0 && level < (NSInteger)thermal.count ? thermal[level] : @"unknown";
    [log addObject:[NSString stringWithFormat:@"%@: footprint %@, additional estimate %.2f MiB, thermal %@",
                    stage, footprint, os_proc_available_memory() / 1048576.0, temperature]];
}

static NSData *Fixture(NSString *file, NSString *__strong *error) {
    NSURL *url = [[NSBundle mainBundle] URLForResource:file withExtension:nil];
    if (!url) {
        *error = [@"Missing bundled fixture: " stringByAppendingString:file];
        return nil;
    }
    NSError *readError = nil;
    NSData *result = [NSData dataWithContentsOfURL:url options:NSDataReadingMappedIfSafe error:&readError];
    if (!result) *error = [NSString stringWithFormat:@"%@: %@", file, readError.localizedDescription];
    return result;
}

static ONNXTensorElementDataType Type(NSDictionary *spec) {
    return [spec[@"bits"] intValue] == 16 ? ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT16
                                         : ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT;
}

static BOOL Input(Runtime rt, NSDictionary *spec, OrtValue **value,
                  NSString *__strong *error) {
    NSArray<NSNumber *> *shape = spec[@"shape"];
    int64_t dimensions[4];
    if (shape.count > 4) {
        *error = @"Fixture input rank exceeds four";
        return NO;
    }
    size_t elements = 1;
    for (NSUInteger i = 0; i < shape.count; i++) {
        dimensions[i] = shape[i].longLongValue;
        elements *= (size_t)dimensions[i];
    }
    NSData *data = Fixture(spec[@"file"], error);
    if (!data) return NO;
    if (data.length != elements * ([spec[@"bits"] unsignedIntValue] / 8)) {
        *error = [@"Unexpected input byte count: " stringByAppendingString:spec[@"file"]];
        return NO;
    }
    if (!Check(rt.api, rt.api->CreateTensorAsOrtValue(rt.allocator, dimensions, shape.count,
                                                     Type(spec), value), spec[@"file"], error)) return NO;
    void *buffer = NULL;
    if (!Check(rt.api, rt.api->GetTensorMutableData(*value, &buffer), @"Input data", error)) return NO;
    memcpy(buffer, data.bytes, data.length);
    return YES;
}

static BOOL Output(Runtime rt, OrtValue *value, NSString *name, NSDictionary *spec,
                   double tolerance, double *maxError, NSMutableArray<NSData *> *digests,
                   NSString *__strong *error) {
    OrtTensorTypeAndShapeInfo *info = NULL;
    ONNXTensorElementDataType type;
    size_t rank, count;
    int64_t dims[4];
    void *raw = NULL;
    BOOL valid = NO;
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    NSData *expected = Fixture(spec[@"file"], error);
    NSArray<NSNumber *> *shape = spec[@"shape"];
    if (!expected) return NO;
    if (!Check(rt.api, rt.api->GetTensorTypeAndShape(value, &info), name, error) ||
        !Check(rt.api, rt.api->GetTensorElementType(info, &type), name, error) ||
        !Check(rt.api, rt.api->GetDimensionsCount(info, &rank), name, error)) goto cleanup;
    if (type != Type(spec) || rank != shape.count || rank > 4) {
        *error = [NSString stringWithFormat:@"%@: unexpected dtype %d or rank %zu", name, type, rank];
        goto cleanup;
    }
    if (!Check(rt.api, rt.api->GetDimensions(info, dims, rank), name, error) ||
        !Check(rt.api, rt.api->GetTensorShapeElementCount(info, &count), name, error)) goto cleanup;
    for (size_t i = 0; i < rank; i++) {
        if (dims[i] != shape[i].longLongValue) {
            *error = [NSString stringWithFormat:@"%@: unexpected dimension %zu (%lld)", name, i,
                      (long long)dims[i]];
            goto cleanup;
        }
    }
    if (expected.length != count * ([spec[@"bits"] unsignedIntValue] / 8)) {
        *error = [@"Unexpected reference byte count: " stringByAppendingString:spec[@"file"]];
        goto cleanup;
    }
    if (!Check(rt.api, rt.api->GetTensorMutableData(value, &raw), name, error)) goto cleanup;
    for (size_t i = 0; i < count; i++) {
        BOOL half = type == ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT16;
        double actual = half ? ((const __fp16 *)raw)[i] : ((const float *)raw)[i];
        double wanted = half ? ((const __fp16 *)expected.bytes)[i] : ((const float *)expected.bytes)[i];
        double delta = fabs(actual - wanted);
        if (!isfinite(actual) || !isfinite(wanted) || delta > tolerance + tolerance * fabs(wanted)) {
            *error = [NSString stringWithFormat:@"%@[%zu]: got %.8g, expected %.8g", name, i, actual, wanted];
            goto cleanup;
        }
        *maxError = MAX(*maxError, delta);
    }
    CC_SHA256(raw, (CC_LONG)expected.length, digest);
    [digests addObject:[NSData dataWithBytes:digest length:sizeof(digest)]];
    valid = YES;
cleanup:
    if (info) rt.api->ReleaseTensorTypeAndShapeInfo(info);
    return valid;
}

static BOOL RunStep(Runtime rt, NSDictionary *step, OrtValue **state, double tolerance,
                    double *elapsed, double *maxError, NSMutableArray<NSData *> *digests,
                    NSMutableArray<NSString *> *log, uint64_t *max, NSUInteger index,
                    NSString *__strong *error) {
    NSDictionary *inputs = step[@"inputs"];
    NSDictionary *outputs = step[@"outputs"];
    NSArray<NSString *> *inputKeys = [inputs.allKeys sortedArrayUsingSelector:@selector(compare:)];
    NSArray<NSString *> *outputKeys = [outputs.allKeys sortedArrayUsingSelector:@selector(compare:)];
    OrtValue *owned[6] = {0};
    const OrtValue *values[6] = {0};
    OrtValue *results[2] = {0};
    const char *inputNames[6], *outputNames[2];
    size_t inputCount = inputKeys.count;
    BOOL passed = NO;
    double start;
    if (inputCount + (*state != NULL) > 6 || outputKeys.count > 2) {
        *error = @"Too many fixture inputs or outputs";
        return NO;
    }
    for (NSUInteger i = 0; i < inputKeys.count; i++) {
        NSString *key = inputKeys[i];
        inputNames[i] = key.UTF8String;
        if (!Input(rt, inputs[key], &owned[i], error)) goto cleanup;
        values[i] = owned[i];
    }
    if (*state) {
        inputNames[inputCount] = "state";
        values[inputCount++] = *state;
    }
    for (NSUInteger i = 0; i < outputKeys.count; i++) outputNames[i] = outputKeys[i].UTF8String;
    start = Now();
    OrtStatus *status = rt.api->Run(rt.session, NULL, inputNames, values, inputCount,
                                   outputNames, outputKeys.count, results);
    *elapsed = Now() - start;
    Sample(log, [NSString stringWithFormat:@"Run %lu return (tensors live)", (unsigned long)index], max);
    if (!Check(rt.api, status, @"CPU Run", error)) goto cleanup;
    for (NSUInteger i = 0; i < outputKeys.count; i++) {
        NSString *key = outputKeys[i];
        if (!Output(rt, results[i], key, outputs[key], tolerance, maxError, digests, error)) goto cleanup;
    }
    if (*state) {
        NSUInteger index = [outputKeys indexOfObject:@"present"];
        if (index == NSNotFound) {
            *error = @"Missing state output";
            goto cleanup;
        }
        rt.api->ReleaseValue(*state);
        *state = results[index];
        results[index] = NULL;
    }
    passed = YES;
cleanup:
    for (size_t i = 0; i < 2; i++) if (results[i]) rt.api->ReleaseValue(results[i]);
    for (size_t i = 0; i < 6; i++) if (owned[i]) rt.api->ReleaseValue(owned[i]);
    return passed;
}

static BOOL RunCycle(NSString *path, NSDictionary *spec, NSMutableArray<NSString *> *log,
                     uint64_t *max, NSMutableArray<NSData *> *digests, NSString *__strong *error) {
    Runtime rt = {.api = OrtGetApiBase()->GetApi(ORT_API_VERSION)};
    if (!rt.api) {
        *error = @"ORT C API version unavailable";
        return NO;
    }
    OrtValue *state = NULL;
    BOOL passed = NO;
    double createStart, first = 0, total = 0, maximumError = 0;
    NSUInteger runs = 0;
    NSArray *steps = spec[@"steps"];
    double tolerance = [spec[@"tolerance"] doubleValue];
    Sample(log, @"Before environment", max);
    if (!Check(rt.api, rt.api->CreateEnv(ORT_LOGGING_LEVEL_WARNING, "AxForgeORT01", &rt.env),
               @"CreateEnv", error) ||
        !Check(rt.api, rt.api->CreateSessionOptions(&rt.options), @"Session options", error) ||
        !Check(rt.api, rt.api->GetAllocatorWithDefaultOptions(&rt.allocator), @"Allocator", error)) goto cleanup;
    // CPU is the default provider. No other execution provider is appended.
    createStart = Now();
    if (!Check(rt.api, rt.api->CreateSession(rt.env, path.fileSystemRepresentation,
                                            rt.options, &rt.session), @"CPU session", error)) goto cleanup;
    [log addObject:[NSString stringWithFormat:@"CPU session creation: %.3f ms", Now() - createStart]];
    Sample(log, @"After session creation", max);
    if (spec[@"state"] && !Input(rt, spec[@"state"], &state, error)) goto cleanup;
    for (NSDictionary *step in steps) {
        @autoreleasepool {
            double elapsed = 0;
            if (!RunStep(rt, step, &state, tolerance, &elapsed, &maximumError, digests, log, max, runs + 1, error)) {
                *error = [NSString stringWithFormat:@"Run %lu: %@", (unsigned long)runs + 1, *error];
                goto cleanup;
            }
            if (!runs) first = elapsed;
            total += elapsed;
            runs++;
        }
    }
    if (!runs) {
        *error = @"Fixture defines zero runs";
        goto cleanup;
    }
    [log addObject:[NSString stringWithFormat:
        @"%lu runs: first %.3f ms, subsequent total %.3f ms, mean %.3f ms, max abs error %.8g",
        (unsigned long)runs, first, total - first, total / runs, maximumError]];
    passed = YES;
cleanup:
    Sample(log, @"Before release", max);
    if (state) rt.api->ReleaseValue(state);
    if (rt.session) rt.api->ReleaseSession(rt.session);
    if (rt.options) rt.api->ReleaseSessionOptions(rt.options);
    if (rt.env) rt.api->ReleaseEnv(rt.env);
    Sample(log, @"After release", max);
    return passed;
}

NSDictionary<NSString *, id> *axforgeORTTest(NSString *name) {
    NSMutableArray<NSString *> *log = [NSMutableArray array];
    NSString *error = nil;
    uint64_t maximum = 0;
    BOOL passed = NO;
    NSString *version = axforgeORTVersion();
    if (![version isEqualToString:@"1.30.0"]) {
        error = [@"Unexpected runtime version: " stringByAppendingString:version];
    } else if ([name isEqualToString:@"version"]) {
        [log addObject:@"Linked ORT 1.30.0"];
        passed = YES;
    } else {
        NSData *data = Fixture([name stringByAppendingPathExtension:@"json"], &error);
        NSURL *model = [[NSBundle mainBundle] URLForResource:name withExtension:@"onnx"];
        if (data && model) {
            NSError *parseError = nil;
            NSDictionary *spec = [NSJSONSerialization JSONObjectWithData:data options:0 error:&parseError];
            if ([spec isKindOfClass:NSDictionary.class]) {
                [log addObject:@"Cycle 1"];
                NSMutableArray<NSData *> *first = [NSMutableArray array];
                NSMutableArray<NSData *> *second = [NSMutableArray array];
                if (RunCycle(model.path, spec, log, &maximum, first, &error)) {
                    [log addObject:@"Cycle 2 (fresh session and initial state)"];
                    passed = RunCycle(model.path, spec, log, &maximum, second, &error);
                    if (passed && ![first isEqualToArray:second]) {
                        passed = NO;
                        error = @"Output or state changed after session reinitialization";
                    }
                    if (passed) [log addObject:@"Reinitialized outputs and states match bit for bit"];
                }
            } else {
                error = parseError.localizedDescription ?: @"Invalid fixture manifest";
            }
        } else if (!error) {
            error = @"Missing bundled ONNX model";
        }
        if (maximum) [log addObject:[NSString stringWithFormat:
            @"Maximum sampled footprint (MiB): %.2f", maximum / 1048576.0]];
    }
    if (error) [log addObject:error];
    return @{@"passed": @(passed), @"detail": [log componentsJoinedByString:@"\n"]};
}
