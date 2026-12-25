// Observe the OS picker that Electron already presents. Never enumerate windows,
// start a capture, or expose a window ID, name or image to the web page.
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <node_api.h>

API_AVAILABLE(macos(14.0))
@interface CloustraPickerObserver : NSObject<SCContentSharingPickerObserver>
@property(nonatomic, assign) napi_threadsafe_function callback;
@end

@implementation CloustraPickerObserver
- (void)contentSharingPicker:(SCContentSharingPicker *)picker didCancelForStream:(SCStream *)stream {}
- (void)contentSharingPickerStartDidFailWithError:(NSError *)error {}
- (void)contentSharingPicker:(SCContentSharingPicker *)picker didUpdateWithFilter:(SCContentFilter *)filter
                   forStream:(SCStream *)stream {
    if (@available(macOS 15.2, *)) {
        NSString *target = @"unsupported";
        if (filter.style == SCShareableContentStyleWindow && filter.includedWindows.count == 1) {
            target = [NSString stringWithFormat:@"window:%u", filter.includedWindows.firstObject.windowID];
        } else if (filter.style == SCShareableContentStyleDisplay && filter.includedDisplays.count == 1) {
            target = [NSString stringWithFormat:@"screen:%u", filter.includedDisplays.firstObject.displayID];
        }
        @synchronized(self) {
            if (!_callback) return;
            char *message = strdup(target.UTF8String);
            if (message && napi_call_threadsafe_function(_callback, message, napi_tsfn_nonblocking) != napi_ok)
                free(message);
        }
    }
}
@end

static CloustraPickerObserver *observer API_AVAILABLE(macos(14.0));

static void sendSelection(napi_env env, napi_value callback, void *context, void *data) {
    napi_value target, receiver;
    if (env && callback && napi_get_undefined(env, &receiver) == napi_ok &&
        napi_create_string_utf8(env, data, NAPI_AUTO_LENGTH, &target) == napi_ok)
        napi_call_function(env, receiver, callback, 1, &target, NULL);
    free(data);
}

static void stopObserver(void *context) {
    if (@available(macOS 15.2, *)) {
        CloustraPickerObserver *old = observer;
        if (!old) return;
        observer = nil;
        [SCContentSharingPicker.sharedPicker removeObserver:old];
        @synchronized(old) {
            napi_release_threadsafe_function(old.callback, napi_tsfn_abort);
            old.callback = NULL;
        }
    }
}

static napi_value observe(napi_env env, napi_callback_info info) {
    size_t count = 1;
    napi_value callback, name, result;
    napi_valuetype type;
    napi_get_boolean(env, false, &result);
    if (@available(macOS 15.2, *)) {
        if (napi_get_cb_info(env, info, &count, &callback, NULL, NULL) != napi_ok) return result;
        if (!count) { stopObserver(NULL); return result; }
        if (observer || napi_typeof(env, callback, &type) != napi_ok || type != napi_function) return result;
        napi_threadsafe_function fn;
        napi_create_string_utf8(env, "CloustraPicker", NAPI_AUTO_LENGTH, &name);
        if (napi_create_threadsafe_function(env, callback, NULL, name, 0, 1, NULL, NULL, NULL,
                                           sendSelection, &fn) != napi_ok) return result;
        napi_unref_threadsafe_function(env, fn);
        observer = [CloustraPickerObserver new];
        observer.callback = fn;
        [SCContentSharingPicker.sharedPicker addObserver:observer];
        napi_get_boolean(env, true, &result);
    }
    return result;
}

NAPI_MODULE_INIT() {
    napi_value fn;
    napi_add_env_cleanup_hook(env, stopObserver, NULL);
    napi_create_function(env, "observe", NAPI_AUTO_LENGTH, observe, NULL, &fn);
    return fn;
}
