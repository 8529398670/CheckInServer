package main

import (
	os "os"

	windows "golang.org/x/sys/windows"
)

// The Windows program is built without a console of its own (scripts/build.sh),
// so that no window shows while the system runs it. Typed in a terminal, it
// writes there.
func init() {
	attach := windows.NewLazySystemDLL( "kernel32.dll" ).NewProc( "AttachConsole" )
	const parent = ^uintptr( 0 )
	if attached , _ , _ := attach.Call( parent ); attached == 0 {
		// Opened from its file: install it.
		if len( os.Args ) == 1 && hasWindowlessStart() { os.Args = append( os.Args , "install" ) }
		return
	}
	for _ , each := range []**os.File{ &os.Stdout , &os.Stderr } {
		// Sent to a file or another program, it stays that.
		if _ , err := ( *each ).Stat(); err == nil { continue }
		if console , err := os.OpenFile( "CONOUT$" , os.O_WRONLY , 0 ); err == nil { *each = console }
	}
}

// hasWindowlessStart says whether this is the build without a console, opened
// with nowhere to write.
func hasWindowlessStart() ( is bool ) {
	_ , err := os.Stdout.Stat()
	is = err != nil
	return
}
