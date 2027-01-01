#import "ORTBridge.h"
#import <onnxruntime/onnxruntime_c_api.h>
NSString *axforgeORTVersion(void) {
    return [NSString stringWithUTF8String:OrtGetApiBase()->GetVersionString()];
}

#import <mach/mach.h>
#import <os/proc.h>
#import <time.h>
#import <math.h>
#import <stdio.h>
#import <string.h>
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

#pragma mark - Fixed full-graph CPU execution

enum { AxStateCount = 64, AxVocabulary = 248320, AxWidth = 2560 };

typedef struct {
    char input[40];
    char output[40];
    int64_t dims[4];
    size_t rank;
    BOOL grows;
} AxStateSpec;

static void AxStateDescription(AxStateSpec specs[AxStateCount]) {
    for (int layer = 0; layer < 32; layer++) {
        AxStateSpec *a = &specs[layer * 2];
        AxStateSpec *b = a + 1;
        if (layer % 4 == 3) {
            snprintf(a->input, sizeof(a->input), "past_key_values.%d.key", layer);
            snprintf(b->input, sizeof(b->input), "past_key_values.%d.value", layer);
            snprintf(a->output, sizeof(a->output), "present.%d.key", layer);
            snprintf(b->output, sizeof(b->output), "present.%d.value", layer);
            a->rank = b->rank = 4;
            a->grows = b->grows = YES;
            a->dims[0] = b->dims[0] = 1;
            a->dims[1] = b->dims[1] = 4;
            a->dims[3] = b->dims[3] = 256;
        } else {
            snprintf(a->input, sizeof(a->input), "past_conv.%d", layer);
            snprintf(b->input, sizeof(b->input), "past_recurrent.%d", layer);
            snprintf(a->output, sizeof(a->output), "present_conv.%d", layer);
            snprintf(b->output, sizeof(b->output), "present_recurrent.%d", layer);
            a->rank = 3;
            b->rank = 4;
            a->dims[0] = b->dims[0] = 1;
            a->dims[1] = 8192;
            a->dims[2] = 3;
            b->dims[1] = 32;
            b->dims[2] = b->dims[3] = 128;
        }
    }
}

static BOOL AxAllocate(Runtime rt, ONNXTensorElementDataType type,
                       const int64_t *dims, size_t rank, OrtValue **value,
                       void **data, NSString *label, NSString *__strong *error) {
    return Check(rt.api, rt.api->CreateTensorAsOrtValue(rt.allocator, dims, rank, type, value), label, error) &&
           Check(rt.api, rt.api->GetTensorMutableData(*value, data), label, error);
}

static BOOL AxTensor(Runtime rt, OrtValue *value, ONNXTensorElementDataType wanted,
                     const int64_t *dims, size_t rank, NSString *label, NSString *__strong *error) {
    if (!value) {
        *error = [label stringByAppendingString:@": missing tensor"];
        return NO;
    }
    OrtTensorTypeAndShapeInfo *info = NULL;
    ONNXTensorElementDataType type;
    size_t actualRank;
    int64_t actual[4];
    BOOL ok = Check(rt.api, rt.api->GetTensorTypeAndShape(value, &info), label, error) &&
        Check(rt.api, rt.api->GetTensorElementType(info, &type), label, error) &&
        Check(rt.api, rt.api->GetDimensionsCount(info, &actualRank), label, error);
    if (ok && (type != wanted || actualRank != rank)) {
        *error = [label stringByAppendingString:@": unexpected type or rank"];
        ok = NO;
    }
    if (ok) {
        ok = Check(rt.api, rt.api->GetDimensions(info, actual, rank), label, error);
        if (ok && memcmp(dims, actual, rank * sizeof(int64_t)) != 0) {
            *error = [label stringByAppendingString:@": unexpected shape"];
            ok = NO;
        }
    }
    if (info) rt.api->ReleaseTensorTypeAndShapeInfo(info);
    return ok;
}

// Detach CPU outputs while their producing session is still alive.
static BOOL AxDetach(Runtime rt, OrtValue *source, OrtValue **output, NSString *__strong *error) {
    const OrtApi *api = rt.api;
    OrtTensorTypeAndShapeInfo *info = NULL;
    ONNXTensorElementDataType type;
    int64_t dims[4];
    size_t rank, count, width = 0;
    void *from = NULL, *to = NULL;
    NSString *label = @"Detach decoder stage output";
    BOOL ok = Check(api, api->GetTensorTypeAndShape(source, &info), label, error) &&
              Check(api, api->GetDimensionsCount(info, &rank), label, error);
    if (ok && rank > 4) {
        *error = @"Unexpected decoder stage output rank.";
        ok = NO;
    }
    if (ok) ok = Check(api, api->GetTensorElementType(info, &type), label, error) &&
                 Check(api, api->GetDimensions(info, dims, rank), label, error) &&
                 Check(api, api->GetTensorShapeElementCount(info, &count), label, error);
    if (info) api->ReleaseTensorTypeAndShapeInfo(info);
    if (!ok) return NO;
    switch (type) {
        case ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT16: width = 2; break;
        case ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT:
        case ONNX_TENSOR_ELEMENT_DATA_TYPE_INT32: width = 4; break;
        default:
            *error = @"Unexpected decoder stage output type.";
            return NO;
    }
    if (count > SIZE_MAX / width) {
        *error = @"Decoder stage output size overflows.";
        return NO;
    }
    if (!AxAllocate(rt, type, dims, rank, output, &to, label, error) ||
        !Check(api, api->GetTensorMutableData(source, &from), label, error)) {
        if (*output) api->ReleaseValue(*output);
        *output = NULL;
        return NO;
    }
    if (count) memcpy(to, from, count * width);
    return YES;
}

// The caller has already verified FP16 type and the exact expected shape for this window.
static BOOL AxCompareSnapshot(Runtime rt, OrtValue *value, size_t count, NSURL *path, BOOL record,
                              NSMutableArray<NSString *> *metrics, NSString *__strong *error) {
    void *buffer = NULL;
    if (!Check(rt.api, rt.api->GetTensorMutableData(value, &buffer), @"Read diagnostic tensor", error)) return NO;
    const _Float16 *actual = buffer;
    for (size_t i = 0; i < count; i++) {
        if (!isfinite((float)actual[i])) {
            *error = [@"Non-finite diagnostic tensor: " stringByAppendingString:path.lastPathComponent];
            return NO;
        }
    }
    NSError *io = nil;
    if (record) {
        NSData *view = [NSData dataWithBytesNoCopy:buffer length:count * sizeof(_Float16) freeWhenDone:NO];
        if ([view writeToURL:path options:NSDataWritingWithoutOverwriting error:&io]) return YES;
    } else {
        NSData *reference = [NSData dataWithContentsOfURL:path options:NSDataReadingMappedIfSafe error:&io];
        if (reference.length == count * sizeof(_Float16)) {
            const _Float16 *expected = reference.bytes;
            double maxAbsolute = 0, sumSquared = 0;
            size_t bitDifferences = 0;
            const uint16_t *actualBits = buffer, *expectedBits = reference.bytes;
            for (size_t i = 0; i < count; i++) {
                double delta = fabs((double)actual[i] - (double)expected[i]);
                maxAbsolute = fmax(maxAbsolute, delta);
                sumSquared += delta * delta;
                bitDifferences += actualBits[i] != expectedBits[i];
            }
            [metrics addObject:[NSString stringWithFormat:@"%@: max abs %.9g, RMS %.9g, bits changed %zu/%zu",
                path.lastPathComponent, maxAbsolute, sqrt(sumSquared / count), bitDifferences, count]];
            return YES;
        }
    }
    *error = io.localizedDescription ?: @"Reference tensor size changed.";
    return NO;
}

@implementation AxForgeCPU {
    Runtime _runtime;
    OrtSession *_embedding;
    OrtSession *_stages[3];
    NSArray<NSString *> *_sequentialPaths;
    NSArray<NSArray<NSString *> *> *_stageInputs;
    NSArray<NSArray<NSString *> *> *_stageOutputs;
    OrtValue *_states[AxStateCount];
    AxStateSpec _specs[AxStateCount];
    OrtRunOptions *_run;
    NSLock *_cancelLock;
    BOOL _cancelled;
    int64_t _past;
    uint64_t _peak;
    NSMutableArray<NSString *> *_log;
}

- (instancetype)init {
    self = [super init];
    if (self) {
        _cancelLock = [NSLock new];
        _log = [NSMutableArray new];
        AxStateDescription(_specs);
    }
    return self;
}

- (NSString *)loadEmbedding:(NSString *)embedding decoder:(NSString *)decoder {
    return [self loadEmbedding:embedding decoder:decoder stages:nil sequential:NO];
}

- (NSString *)loadEmbedding:(NSString *)embedding decoderStages:(NSArray<NSString *> *)stages sequential:(BOOL)sequential {
    if (stages.count != 3) return @"Expected three fixed decoder stages.";
    return [self loadEmbedding:embedding decoder:nil stages:stages sequential:sequential];
}

- (NSString *)loadEmbedding:(NSString *)embedding decoder:(NSString *)decoder stages:(NSArray<NSString *> *)stages sequential:(BOOL)sequential {
    if (_runtime.env) return @"Sessions are already loaded.";
    _runtime.api = OrtGetApiBase()->GetApi(ORT_API_VERSION);
    if (!_runtime.api || ![axforgeORTVersion() isEqualToString:@"1.30.0"]) {
        return @"Expected ONNX Runtime 1.30.0.";
    }
    const OrtApi *api = _runtime.api;
    NSString *error = nil;
    [_log removeAllObjects];
    _peak = 0;
    Sample(_log, @"Before CPU session creation", &_peak);
    [self savePhase:@"Creating CPU embedding session"];
    [_log addObject:@"CPU memory profile: arena disabled; memory pattern disabled; graph and weights unchanged"];
    if (!Check(api, api->CreateEnv(ORT_LOGGING_LEVEL_WARNING, "AxForgeFixedModel", &_runtime.env),
               @"Create environment", &error) ||
        !Check(api, api->CreateSessionOptions(&_runtime.options), @"Create session options", &error) ||
        !Check(api, api->DisableCpuMemArena(_runtime.options), @"Disable CPU memory arena", &error) ||
        !Check(api, api->DisableMemPattern(_runtime.options), @"Disable memory pattern", &error) ||
        !Check(api, api->GetAllocatorWithDefaultOptions(&_runtime.allocator), @"Get CPU allocator", &error) ||
        !Check(api, api->CreateSession(_runtime.env, embedding.fileSystemRepresentation,
                                      _runtime.options, &_embedding), @"Create embedding session", &error)) {
        Sample(_log, @"Embedding session creation failed", &_peak);
        [self unload];
        return error;
    }
    Sample(_log, @"After embedding session creation", &_peak);
    size_t embedInputs, embedOutputs;
    if (!Check(api, api->SessionGetInputCount(_embedding, &embedInputs), @"Embedding input count", &error) ||
        !Check(api, api->SessionGetOutputCount(_embedding, &embedOutputs), @"Embedding output count", &error) ||
        embedInputs != 1 || embedOutputs != 1) {
        [self unload];
        return error ?: @"Unexpected fixed embedding input or output count.";
    }

    if (stages) {
        NSMutableArray *inputs = [NSMutableArray array];
        NSMutableArray *outputs = [NSMutableArray array];
        for (NSUInteger i = 0; i < stages.count; i++) {
            NSString *phase = [NSString stringWithFormat:@"Creating CPU decoder stage %lu", (unsigned long)(i + 1)];
            [self savePhase:phase];
            if (!Check(api, api->CreateSession(_runtime.env, stages[i].fileSystemRepresentation,
                                              _runtime.options, &_stages[i]), phase, &error)) break;
            NSArray *ins = [self namesForSession:_stages[i] input:YES error:&error];
            NSArray *outs = ins ? [self namesForSession:_stages[i] input:NO error:&error] : nil;
            if (sequential) {
                api->ReleaseSession(_stages[i]);
                _stages[i] = NULL;
            }
            if (!outs) break;
            [inputs addObject:ins];
            [outputs addObject:outs];
            Sample(_log, phase, &_peak);
        }
        if (outputs.count != 3) {
            [self unload];
            return error ?: @"Could not load fixed decoder stages.";
        }
        if (sequential) _sequentialPaths = [stages copy];
        _stageInputs = [inputs copy];
        _stageOutputs = [outputs copy];
    } else {
        [self savePhase:@"Creating CPU decoder session"];
        if (!Check(api, api->CreateSession(_runtime.env, decoder.fileSystemRepresentation,
                                          _runtime.options, &_runtime.session), @"Create decoder session", &error)) {
            Sample(_log, @"Decoder session creation failed", &_peak);
            [self unload];
            return error;
        }
        Sample(_log, @"After decoder session creation", &_peak);
        size_t decoderInputs, decoderOutputs;
        if (!Check(api, api->SessionGetInputCount(_runtime.session, &decoderInputs), @"Decoder input count", &error) ||
            !Check(api, api->SessionGetOutputCount(_runtime.session, &decoderOutputs), @"Decoder output count", &error) ||
            decoderInputs != 68 || decoderOutputs != 65) {
            [self unload];
            return error ?: @"Unexpected fixed decoder input or output count.";
        }
    }
    [self savePhase:@"CPU sessions loaded"];
    return nil;
}

- (NSArray<NSString *> *)namesForSession:(OrtSession *)session input:(BOOL)input error:(NSString *__strong *)error {
    const OrtApi *api = _runtime.api;
    size_t count = 0;
    OrtStatus *status = input ? api->SessionGetInputCount(session, &count) : api->SessionGetOutputCount(session, &count);
    if (!Check(api, status, @"Decoder stage tensor count", error)) return nil;
    if (!count || count > 68) {
        *error = @"Unexpected decoder stage tensor count.";
        return nil;
    }
    NSMutableArray<NSString *> *names = [NSMutableArray arrayWithCapacity:count];
    for (size_t i = 0; i < count; i++) {
        char *name = NULL;
        status = input ? api->SessionGetInputName(session, i, _runtime.allocator, &name)
                       : api->SessionGetOutputName(session, i, _runtime.allocator, &name);
        BOOL ok = Check(api, status, @"Decoder stage tensor name", error);
        NSString *text = name && ok ? [NSString stringWithUTF8String:name] : nil;
        if (name) _runtime.allocator->Free(_runtime.allocator, name);
        if (!text.length || [names containsObject:text]) {
            if (ok) *error = @"Invalid or duplicate decoder stage tensor name.";
            return nil;
        }
        [names addObject:text];
    }
    return names;
}

- (BOOL)runStages:(const char *const *)inputs feed:(const OrtValue *const *)feed
          outputs:(const char *const *)outputs result:(OrtValue **)result error:(NSString *__strong *)error {
    const OrtApi *api = _runtime.api;
    NSMutableDictionary<NSString *, NSValue *> *available = [NSMutableDictionary dictionary];
    NSMutableDictionary<NSString *, NSNumber *> *final = [NSMutableDictionary dictionary];
    NSMutableDictionary<NSString *, NSValue *> *boundaries = [NSMutableDictionary dictionary];
    for (size_t i = 0; i < 68; i++) available[@(inputs[i])] = [NSValue valueWithPointer:feed[i]];
    for (size_t i = 0; i < 65; i++) final[@(outputs[i])] = @(i);

    BOOL ok = YES;
    for (NSUInteger stage = 0; stage < 3 && ok; stage++) {
        const char *inputNames[68], *outputNames[68];
        const OrtValue *values[68];
        OrtValue *produced[68] = {0};
        NSArray<NSString *> *ins = _stageInputs[stage], *outs = _stageOutputs[stage];
        NSString *phase = [NSString stringWithFormat:@"CPU decoder stage %lu", (unsigned long)(stage + 1)];
        for (NSUInteger i = 0; i < ins.count; i++) {
            inputNames[i] = ins[i].UTF8String;
            values[i] = [available[ins[i]] pointerValue];
            if (!values[i]) {
                *error = [phase stringByAppendingString:@": missing input tensor"];
                ok = NO;
                break;
            }
        }
        if (!ok) break;
        for (NSUInteger i = 0; i < outs.count; i++) outputNames[i] = outs[i].UTF8String;
        [_cancelLock lock];
        BOOL cancelled = _cancelled;
        [_cancelLock unlock];
        if (cancelled) { ok = NO; break; }

        [self savePhase:phase];
        double started = Now();
        OrtSession *session = _stages[stage];
        if (_sequentialPaths && !Check(api, api->CreateSession(_runtime.env,
                _sequentialPaths[stage].fileSystemRepresentation, _runtime.options, &session), phase, error)) {
            if (session) api->ReleaseSession(session);
            ok = NO;
            break;
        }
        if (_sequentialPaths) Sample(_log, [phase stringByAppendingString:@": loaded"], &_peak);
        ok = Check(api, api->Run(session, _run, inputNames, values, ins.count,
                                 outputNames, outs.count, produced), phase, error);
        for (NSUInteger i = 0; i < outs.count; i++) {
            OrtValue *value = produced[i];
            NSString *name = outs[i];
            NSNumber *index = final[name];
            if (ok && (!value || available[name] || (index && result[index.unsignedIntegerValue]))) {
                *error = [phase stringByAppendingString:@": missing or duplicate output tensor"];
                ok = NO;
            }
            if (ok && _sequentialPaths) {
                OrtValue *detached = NULL;
                ok = AxDetach(_runtime, value, &detached, error);
                api->ReleaseValue(value);
                value = detached;
            }
            if (ok && index) {
                result[index.unsignedIntegerValue] = value;
            } else if (ok) {
                NSValue *reference = [NSValue valueWithPointer:value];
                available[name] = reference;
                boundaries[name] = reference;
            } else if (value) {
                api->ReleaseValue(value);
            }
        }
        Sample(_log, phase, &_peak);
        if (_sequentialPaths) {
            api->ReleaseSession(session);
            Sample(_log, [phase stringByAppendingString:@": released"], &_peak);
        }
        [_log addObject:[NSString stringWithFormat:@"%@: %.1f ms", phase, Now() - started]];
        for (NSString *name in boundaries.allKeys) {
            BOOL usedAgain = NO;
            for (NSUInteger next = stage + 1; next < 3; next++) {
                if ([_stageInputs[next] containsObject:name]) { usedAgain = YES; break; }
            }
            if (!usedAgain) {
                api->ReleaseValue(boundaries[name].pointerValue);
                [boundaries removeObjectForKey:name];
                [available removeObjectForKey:name];
            }
        }
    }
    for (NSValue *boundary in boundaries.allValues) api->ReleaseValue(boundary.pointerValue);
    return ok;
}

- (NSString *)beginGeneration {
    if ((!_runtime.session && !_stageInputs) || _run) return @"Cannot start generation in the current state.";
    NSString *error = nil;
    [_cancelLock lock];
    _cancelled = NO;
    BOOL created = Check(_runtime.api, _runtime.api->CreateRunOptions(&_run), @"Create run options", &error);
    [_cancelLock unlock];
    if (!created) return error;
    _past = 0;
    [self savePhase:@"Allocating generation state"];
    for (size_t i = 0; i < AxStateCount; i++) {
        AxStateSpec spec = _specs[i];
        void *buffer = NULL;
        NSString *label = [NSString stringWithUTF8String:spec.input];
        if (!AxAllocate(_runtime, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT16, spec.dims, spec.rank,
                        &_states[i], &buffer, label, &error)) {
            [self finishGeneration];
            return error;
        }
        size_t count = 1;
        for (size_t dim = 0; dim < spec.rank; dim++) count *= (size_t)spec.dims[dim];
        if (count) memset(buffer, 0, count * sizeof(uint16_t));
    }
    return nil;
}

- (NSDictionary<NSString *, id> *)step:(NSArray<NSNumber *> *)ids {
    return [self step:ids reference:nil record:NO];
}

- (NSDictionary<NSString *, id> *)step:(NSArray<NSNumber *> *)ids reference:(NSURL *)directory record:(BOOL)record {
    if (!_run || !ids.count || ids.count > 262144 || _past + (int64_t)ids.count > 262144 ||
        (_past != 0 && ids.count != 1)) return @{@"error": @"Invalid fixed-model inference window."};

    Runtime rt = _runtime;
    const OrtApi *api = rt.api;
    const int64_t length = (int64_t)ids.count;
    const int64_t total = _past + length;
    const int64_t inputDims[] = {1, length};
    const int64_t embeddingDims[] = {1, length, AxWidth};
    const int64_t maskDims[] = {1, total};
    const int64_t positionDims[] = {3, 1, length};
    const int64_t logitsDims[] = {1, 1, AxVocabulary};
    const char *embeddingInputNames[] = {"input_ids"};
    const char *embeddingOutputNames[] = {"inputs_embeds"};
    const char *inputs[68] = {"inputs_embeds", "attention_mask", "position_ids", "num_logits_to_keep"};
    const char *outputs[65] = {"logits"};
    OrtValue *embedInput = NULL;
    OrtValue *owned[4] = {0};
    const OrtValue *feed[68] = {0};
    OrtValue *result[65] = {0};
    void *idBuffer = NULL, *maskBuffer = NULL, *positionBuffer = NULL, *keepBuffer = NULL, *logitBuffer = NULL;
    NSString *error = nil;
    NSString *phase = _past == 0 ? @"Prefill" : @"Decode";
    int64_t best = 0;
    float maximum = -INFINITY;
    float runnerUp = -INFINITY;
    NSDictionary *report = nil;
    double started = Now();
    NSMutableArray<NSString *> *metrics = directory ? [NSMutableArray array] : nil;

    [self savePhase:[phase stringByAppendingString:@": embedding and input preparation"]];
    if (!AxAllocate(rt, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, inputDims, 2, &embedInput, &idBuffer,
                    @"Embedding IDs", &error)) goto done;
    for (int64_t i = 0; i < length; i++) {
        int64_t id = ids[(NSUInteger)i].longLongValue;
        if (id < 0 || id >= AxVocabulary) {
            error = @"Embedding token ID is outside the fixed vocabulary.";
            goto done;
        }
        ((int64_t *)idBuffer)[i] = id;
    }
    const OrtValue *embeddingFeed[] = {embedInput};
    if (!Check(api, api->Run(_embedding, _run, embeddingInputNames, embeddingFeed, 1,
                            embeddingOutputNames, 1, owned), @"Embedding run", &error) ||
        !AxTensor(rt, owned[0], ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, embeddingDims, 3,
                  @"Embedding output", &error) ||
        !AxAllocate(rt, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, maskDims, 2, &owned[1], &maskBuffer,
                    @"Attention mask", &error) ||
        !AxAllocate(rt, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, positionDims, 3, &owned[2], &positionBuffer,
                    @"Position IDs", &error) ||
        !AxAllocate(rt, ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64, NULL, 0, &owned[3], &keepBuffer,
                    @"Logits count", &error)) goto done;
    for (int64_t i = 0; i < total; i++) ((int64_t *)maskBuffer)[i] = 1;
    for (int64_t i = 0; i < 3 * length; i++) ((int64_t *)positionBuffer)[i] = _past + i % length;
    *(int64_t *)keepBuffer = 1;
    for (size_t i = 0; i < 4; i++) feed[i] = owned[i];
    for (size_t i = 0; i < AxStateCount; i++) {
        inputs[4 + i] = _specs[i].input;
        outputs[1 + i] = _specs[i].output;
        feed[4 + i] = _states[i];
    }
    [self savePhase:[phase stringByAppendingString:@": decoder Run"]];
    BOOL decoded = _stageInputs ? [self runStages:inputs feed:feed outputs:outputs result:result error:&error]
                             : Check(api, api->Run(rt.session, _run, inputs, feed, 68, outputs, 65, result), phase, &error);
    if (!decoded ||
        !AxTensor(rt, result[0], ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT16, logitsDims, 3, @"Logits", &error) ||
        !Check(api, api->GetTensorMutableData(result[0], &logitBuffer), @"Read logits", &error)) goto done;
    for (size_t i = 0; i < AxStateCount; i++) {
        AxStateSpec spec = _specs[i];
        if (spec.grows) spec.dims[2] = total;
        if (!AxTensor(rt, result[1 + i], ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT16, spec.dims, spec.rank,
                      [NSString stringWithUTF8String:spec.output], &error)) goto done;
        if (_stageInputs) {
            void *state = NULL;
            if (!Check(api, api->GetTensorMutableData(result[1 + i], &state), @"Read state", &error)) goto done;
            size_t elements = 1;
            for (size_t dim = 0; dim < spec.rank; dim++) elements *= (size_t)spec.dims[dim];
            const uint16_t *bits = state;
            for (size_t element = 0; element < elements; element++) {
                if ((bits[element] & 0x7c00) == 0x7c00) {
                    error = [NSString stringWithFormat:@"Non-finite decoder state: %s", spec.output];
                    goto done;
                }
            }
        }
    }
    for (int64_t i = 0; i < AxVocabulary; i++) {
        float value = (float)((const _Float16 *)logitBuffer)[i];
        if (!isfinite(value)) {
            error = @"Non-finite decoder logits.";
            goto done;
        }
        if (value > maximum) {
            runnerUp = maximum;
            maximum = value;
            best = i;
        } else if (value > runnerUp) {
            runnerUp = value;
        }
    }

    Sample(_log, [phase stringByAppendingString:@": validated outputs"], &_peak);
    double inferenceMilliseconds = Now() - started;
    if (directory) {
        for (size_t i = 0; i < 65; i++) {
            size_t count = AxVocabulary;
            if (i) {
                AxStateSpec spec = _specs[i - 1];
                if (spec.grows) spec.dims[2] = total;
                count = 1;
                for (size_t dimension = 0; dimension < spec.rank; dimension++) count *= (size_t)spec.dims[dimension];
            }
            NSURL *path = [directory URLByAppendingPathComponent:
                [NSString stringWithFormat:@"%lld-%s.f16", total, outputs[i]]];
            if (!AxCompareSnapshot(rt, result[i], count, path, record, metrics, &error)) goto done;
        }
    }
    [_cancelLock lock];
    if (!_cancelled) {
        for (size_t i = 0; i < AxStateCount; i++) {
            api->ReleaseValue(_states[i]);
            _states[i] = result[1 + i];
            result[1 + i] = NULL;
        }
        _past = total;
        report = @{@"token": @(best), @"logit": @(maximum), @"margin": @(maximum - runnerUp),
                   @"milliseconds": @(inferenceMilliseconds), @"comparison": metrics ?: @[]};
    }
    [_cancelLock unlock];

done:
    Sample(_log, [NSString stringWithFormat:@"%@ (%lld input, %lld total)", phase, length, total], &_peak);
    if (_log.count > 256) [_log removeObjectsInRange:NSMakeRange(0, _log.count - 256)];
    if (embedInput) api->ReleaseValue(embedInput);
    for (size_t i = 0; i < 4; i++) if (owned[i]) api->ReleaseValue(owned[i]);
    for (size_t i = 0; i < 65; i++) if (result[i]) api->ReleaseValue(result[i]);
    [_cancelLock lock];
    BOOL cancelled = _cancelled;
    [_cancelLock unlock];
    [self savePhase:cancelled ? @"Generation cancelled" : (error ?: [phase stringByAppendingString:@" complete"])];
    if (cancelled) return @{@"cancelled": @YES};
    return report ?: @{@"error": error ?: @"Decoder produced no result."};
}

- (void)cancel {
    [_cancelLock lock];
    _cancelled = YES;
    if (_run) {
        OrtStatus *status = _runtime.api->RunOptionsSetTerminate(_run);
        if (status) _runtime.api->ReleaseStatus(status);
    }
    [_cancelLock unlock];
}

- (void)finishGeneration {
    [_cancelLock lock];
    if (_run) {
        _runtime.api->ReleaseRunOptions(_run);
        _run = NULL;
    }
    [_cancelLock unlock];
    for (size_t i = 0; i < AxStateCount; i++) {
        if (_states[i]) {
            _runtime.api->ReleaseValue(_states[i]);
            _states[i] = NULL;
        }
    }
    _past = 0;
}

- (NSArray<NSString *> *)measurements {
    return [_log arrayByAddingObject:[NSString stringWithFormat:@"Peak sampled footprint: %.2f MiB", _peak / 1048576.0]];
}

- (void)savePhase:(NSString *)phase {
    NSURL *support = [NSFileManager.defaultManager URLForDirectory:NSApplicationSupportDirectory
                                                          inDomain:NSUserDomainMask appropriateForURL:nil
                                                            create:YES error:nil];
    if (!support) return;
    NSURL *path = [support URLByAppendingPathComponent:@"AxForgeLastInferencePhase.txt"];
    NSString *sample = _log.lastObject ?: @"No memory sample";
    NSString *record = [NSString stringWithFormat:@"%@\n%@\n%@\n", NSDate.date, phase, sample];
    NSError *error = nil;
    if (![record writeToURL:path atomically:YES encoding:NSUTF8StringEncoding error:&error]) {
        NSLog(@"AxForge inference phase record: %@", error.localizedDescription);
    }
}

- (void)unload {
    BOOL hadSessions = _runtime.env != NULL;
    [self finishGeneration];
    const OrtApi *api = _runtime.api;
    if (_runtime.session) api->ReleaseSession(_runtime.session);
    for (size_t i = 0; i < 3; i++) {
        if (_stages[i]) api->ReleaseSession(_stages[i]);
        _stages[i] = NULL;
    }
    _sequentialPaths = nil;
    _stageInputs = nil;
    _stageOutputs = nil;
    if (_embedding) api->ReleaseSession(_embedding);
    if (_runtime.options) api->ReleaseSessionOptions(_runtime.options);
    if (_runtime.env) api->ReleaseEnv(_runtime.env);
    _embedding = NULL;
    _runtime = (Runtime){0};
    if (hadSessions) Sample(_log, @"After releasing CPU sessions", &_peak);
}

- (void)dealloc {
    [self unload];
}
@end
