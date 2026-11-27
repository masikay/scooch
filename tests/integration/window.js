// A plain libadwaita window used by the integration test, with the rounded
// corners of most applications. Usage: gjs -m window.js TITLE [TOP BOTTOM]
// TOP and BOTTOM override the corner radius in pixels.
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import GLib from 'gi://GLib';
import System from 'system';

Adw.init();
const [title, top, bottom] = System.programArgs;
if (top !== undefined) {
    const provider = new Gtk.CssProvider();
    provider.load_from_string(
        `window.csd { border-radius: ${top}px ${top}px ${bottom}px ${bottom}px; }`);
    Gtk.StyleContext.add_provider_for_display(
        Gdk.Display.get_default(), provider, Gtk.STYLE_PROVIDER_PRIORITY_USER);
}
const content = new Adw.ToolbarView();
content.add_top_bar(new Adw.HeaderBar());
const window = new Adw.Window({title, content, default_width: 420, default_height: 300});
window.present();
new GLib.MainLoop(null, false).run();
