// Run only inside the isolated Linux test display. Inspect our own GTK window.
import {app} from 'electron';
import {writeSync} from 'node:fs';
import {strict as assert} from 'node:assert';
import {setTimeout as delay} from 'node:timers/promises';
import koffi from 'koffi';
import {linuxAboutPanelOptions} from '../installation.mjs';
import {screenshotDisplayOptions} from './screenshot-test-display.mjs';

assert.ok(!screenshotDisplayOptions().skip);
const [dir,version]=process.argv.slice(-2),name='云舱 Cloustra·开发版';
app.setPath('userData',dir);
// Let Electron finish loading the entry module so it can emit ready.
void app.whenReady().then(async()=>{
 const gtk=koffi.load('libgtk-3.so.0');
 const type=gtk.func('size_t gtk_about_dialog_get_type(void)')();
 const check=gtk.func('int g_type_check_instance_is_a(void *, size_t)');
 const nth=gtk.func('void *g_list_nth_data(void *, unsigned int)');
 app.setAboutPanelOptions(linuxAboutPanelOptions(dir,{name,version,localInstall:true}));
 app.showAboutPanel();
 await delay(200);
 const windows=gtk.func('void *gtk_window_list_toplevels(void)')();
 let dialog;
 for(let i=0; (dialog=nth(windows,i)); i++)if(check(dialog,type))break;
 gtk.func('void g_list_free(void *)')(windows);
 assert.ok(dialog,'GTK About dialog was not created');
 assert.ok(gtk.func('int gtk_widget_get_visible(void *)')(dialog));
 assert.equal(gtk.func('const char *gtk_about_dialog_get_program_name(void *)')(dialog),name);
 const logo=gtk.func('void *gtk_about_dialog_get_logo(void *)')(dialog);
 assert.ok(logo,'GTK could not load the PNG');
 assert.equal(gtk.func('int gdk_pixbuf_get_width(void *)')(logo),64);
 writeSync(1,gtk.func('const char *gtk_about_dialog_get_version(void *)')(dialog));
 app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});
