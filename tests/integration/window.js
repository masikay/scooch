// A plain GTK window used by the integration test. Usage: gjs -m window.js TITLE
import Gtk from 'gi://Gtk?version=4.0';
import GLib from 'gi://GLib';
import System from 'system';

Gtk.init();
const window = new Gtk.Window({title: System.programArgs[0], default_width: 420, default_height: 300});
window.present();
new GLib.MainLoop(null, false).run();
