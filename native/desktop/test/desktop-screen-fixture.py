"""A separate X11 application, only on the authenticated, isolated test display."""
import ctypes as c
import json
import os
import sys

if os.environ.get('DISPLAY') != os.environ.get('CLOUSTRA_TEST_ISOLATED_DISPLAY'):
    raise RuntimeError('Refusing to use a non-test display')
x = c.CDLL('libX11.so.6')
def api(name, result, *args):
    fn = getattr(x, name)
    fn.restype, fn.argtypes = result, list(args)
    return fn
ptr, window, atom = c.c_void_p, c.c_ulong, c.c_ulong
open_display = api('XOpenDisplay', ptr, c.c_char_p)
display = open_display(None)
if not display:
    raise RuntimeError('Unable to open isolated display')
root = api('XDefaultRootWindow', window, ptr)(display)
create = api('XCreateSimpleWindow', window, ptr, window, c.c_int, c.c_int, c.c_uint, c.c_uint, c.c_uint, c.c_ulong, c.c_ulong)
external = create(display, root, 120, 140, 520, 340, 0, 0, 0xD42C38)
api('XSetWindowBackground', c.c_int, ptr, window, c.c_ulong)(display, root, 0x124F86)
clear = api('XClearWindow', c.c_int, ptr, window)
clear(display, root)
api('XStoreName', c.c_int, ptr, window, c.c_char_p)(display, external, b'Cloustra External Window Fixture')
intern = api('XInternAtom', atom, ptr, c.c_char_p, c.c_bool)
change = api('XChangeProperty', c.c_int, ptr, window, atom, atom, c.c_int, c.c_int, c.c_void_p, c.c_int)
def property32(target, name, kind, values):
    data = (c.c_ulong * len(values))(*values)
    change(display, target, intern(display, name.encode(), False), intern(display, kind.encode(), False), 32, 0, data, len(values))
# Supply the standard window-manager metadata in this intentionally WM-free server.
property32(external, 'WM_STATE', 'WM_STATE', [1, 0])
property32(external, '_NET_WM_WINDOW_TYPE', 'ATOM', [intern(display, b'_NET_WM_WINDOW_TYPE_NORMAL', False)])
property32(root, '_NET_CLIENT_LIST', 'WINDOW', [external])
property32(root, '_NET_CLIENT_LIST_STACKING', 'WINDOW', [external])
property32(root, '_NET_ACTIVE_WINDOW', 'WINDOW', [external])
map_window = api('XMapWindow', c.c_int, ptr, window)
raise_window = api('XRaiseWindow', c.c_int, ptr, window)
focus = api('XSetInputFocus', c.c_int, ptr, window, c.c_int, c.c_ulong)
sync = api('XSync', c.c_int, ptr, c.c_bool)
map_window(display, external)
clear(display, external)
def activate():
    raise_window(display, external)
    focus(display, external, 2, 0)
    sync(display, False)
activate()
print(json.dumps({'ready': True, 'windowId': external}), flush=True)
for line in sys.stdin:
    command = line.strip()
    if command == 'key':
        activate()
        xtest = c.CDLL('libXtst.so.6')
        fake = xtest.XTestFakeKeyEvent
        fake.argtypes = [ptr, c.c_uint, c.c_bool, c.c_ulong]
        symbol = api('XStringToKeysym', c.c_ulong, c.c_char_p)
        keycode = api('XKeysymToKeycode', c.c_uint, ptr, c.c_ulong)
        keys = [keycode(display, symbol(name)) for name in [b'Control_L', b'Alt_L', b'a']]
        for key in keys:
            fake(display, key, True, 0)
        for key in reversed(keys):
            fake(display, key, False, 0)
        sync(display, False)
    elif command == 'focus':
        activate()
    elif command == 'quit':
        break
    print(json.dumps({'done': command}), flush=True)
api('XDestroyWindow', c.c_int, ptr, window)(display, external)
api('XCloseDisplay', c.c_int, ptr)(display)
