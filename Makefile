UUID = scooch@astolfisullaluna.it
BUILD = build
SOURCES = metadata.json extension.js prefs.js stylesheet.css lib schemas

.PHONY: pack install uninstall test clean

pack:
	mkdir -p $(BUILD)
	gnome-extensions pack --force --extra-source=lib --extra-source=LICENSE --out-dir=$(BUILD) .

install: pack
	gnome-extensions install --force $(BUILD)/$(UUID).shell-extension.zip

uninstall:
	gnome-extensions uninstall $(UUID)

test:
	gjs -m tests/tree.test.js

clean:
	rm -rf $(BUILD)
