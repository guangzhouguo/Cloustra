#include <limits.h>
#include <node_api.h>
#include <pthread.h>
#include <string.h>

extern bool cloustraSparkleInitialize(const char *project, const char *data, void (*reload)(void));
extern bool cloustraSparkleHostReady(void);
extern bool cloustraSparkleCheck(void);
extern bool cloustraSparkleCanQuit(void);
extern bool cloustraSparkleIsRecovering(void);
extern void cloustraSparkleSetChinese(bool chinese);
extern void cloustraSparkleShutdown(void);

// AppKit and the updater belong to the main process's main thread. Never
// access these globals or the Swift controller from a Node worker.
static napi_env owner;
static napi_threadsafe_function reloadCallback;

static napi_value boolean(napi_env env, bool value) {
    napi_value result;
    return napi_get_boolean(env, value, &result) == napi_ok ? result : NULL;
}

static bool readString(napi_env env, napi_value value, char *out, size_t capacity) {
    size_t length, written;
    return napi_get_value_string_utf8(env, value, NULL, 0, &length) == napi_ok &&
        length > 0 && length < capacity &&
        napi_get_value_string_utf8(env, value, out, capacity, &written) == napi_ok &&
        written == length && strlen(out) == length;
}

// Recovery can finish on an AppKit timer outside a JavaScript call. Queue
// reload on the owning Node event loop without keeping Electron alive.
static void reload(void) {
    if (reloadCallback) napi_call_threadsafe_function(reloadCallback, NULL, napi_tsfn_nonblocking);
}

static void shutdownUpdater(void *unused) {
    (void)unused;
    cloustraSparkleShutdown();
    napi_release_threadsafe_function(reloadCallback, napi_tsfn_abort);
    reloadCallback = NULL;
    owner = NULL;
}

static napi_value initialize(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value args[3], name;
    napi_valuetype type;
    char project[PATH_MAX], data[PATH_MAX];
    if (!pthread_main_np() || owner ||
        napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 3 ||
        !readString(env, args[0], project, sizeof(project)) || project[0] != '/' ||
        !readString(env, args[1], data, sizeof(data)) || data[0] != '/' ||
        napi_typeof(env, args[2], &type) != napi_ok || type != napi_function ||
        napi_create_string_utf8(env, "CloustraSparkleReload", NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_threadsafe_function(env, args[2], NULL, name, 1, 1, NULL, NULL, NULL,
                                        NULL, &reloadCallback) != napi_ok) return boolean(env, false);
    if (napi_unref_threadsafe_function(env, reloadCallback) != napi_ok ||
        !cloustraSparkleInitialize(project, data, reload) ||
        napi_add_env_cleanup_hook(env, shutdownUpdater, NULL) != napi_ok) {
        shutdownUpdater(NULL);
        return boolean(env, false);
    }
    owner = env;
    return boolean(env, true);
}

static napi_value hostReady(napi_env env, napi_callback_info info) {
    (void)info;
    return boolean(env, pthread_main_np() && env == owner && cloustraSparkleHostReady());
}

static napi_value check(napi_env env, napi_callback_info info) {
    (void)info;
    return boolean(env, pthread_main_np() && env == owner && cloustraSparkleCheck());
}

static napi_value canQuit(napi_env env, napi_callback_info info) {
    (void)info;
    return boolean(env, pthread_main_np() && (!owner || (env == owner && cloustraSparkleCanQuit())));
}

static napi_value isRecovering(napi_env env, napi_callback_info info) {
    (void)info;
    return boolean(env, pthread_main_np() && env == owner && cloustraSparkleIsRecovering());
}

static napi_value setLanguage(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value value;
    char language[8];
    if (!pthread_main_np() || env != owner ||
        napi_get_cb_info(env, info, &argc, &value, NULL, NULL) != napi_ok || argc != 1 ||
        !readString(env, value, language, sizeof(language)) ||
        (strcmp(language, "zh-CN") && strcmp(language, "en"))) return boolean(env, false);
    cloustraSparkleSetChinese(strcmp(language, "zh-CN") == 0);
    return boolean(env, true);
}

NAPI_MODULE_INIT() {
    const napi_property_descriptor methods[] = {
        {.utf8name = "initialize", .method = initialize},
        {.utf8name = "hostReady", .method = hostReady},
        {.utf8name = "check", .method = check},
        {.utf8name = "canQuit", .method = canQuit},
        {.utf8name = "isRecovering", .method = isRecovering},
        {.utf8name = "setLanguage", .method = setLanguage}
    };
    return napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods) == napi_ok ? exports : NULL;
}
