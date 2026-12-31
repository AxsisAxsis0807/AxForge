#import "ORTBridge.h"
#import <onnxruntime/onnxruntime_c_api.h>
NSString *axforgeORTVersion(void) {
    return [NSString stringWithUTF8String:OrtGetApiBase()->GetVersionString()];
}
