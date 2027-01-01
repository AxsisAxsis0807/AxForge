#import <Foundation/Foundation.h>
NSString * _Nonnull axforgeORTVersion(void);
NSDictionary<NSString *, id> * _Nonnull axforgeORTTest(NSString * _Nonnull name);

/// Calls other than cancel must be serialized by the owner.
@interface AxForgeCPU : NSObject
- (nullable NSString *)loadEmbedding:(NSString * _Nonnull)embedding
                             decoder:(NSString * _Nonnull)decoder;
- (nullable NSString *)loadEmbedding:(NSString * _Nonnull)embedding
                       decoderStages:(NSArray<NSString *> * _Nonnull)stages
                           sequential:(BOOL)sequential;
- (nullable NSString *)beginGeneration;
- (NSDictionary<NSString *, id> * _Nonnull)step:(NSArray<NSNumber *> * _Nonnull)ids;
- (NSDictionary<NSString *, id> * _Nonnull)step:(NSArray<NSNumber *> * _Nonnull)ids
                                      reference:(NSURL * _Nullable)directory
                                         record:(BOOL)record;
- (void)cancel;
- (void)finishGeneration;
- (void)unload;
- (NSArray<NSString *> * _Nonnull)measurements;
@end
