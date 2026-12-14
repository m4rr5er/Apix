// Unconditional: even debug builds must not create a console window — pi-host and
// pi's shell children inherit it, and users see a stray black window next to the app.
#![windows_subsystem = "windows"]

fn main() {
    apix_lib::run()
}
