package service

import (
	bytes "bytes"
	xml "encoding/xml"
	fmt "fmt"
	log "log"
	os "os"
	filepath "path/filepath"
	strings "strings"
)

// Started again if it crashes, not if it was told to stop.
const agentFile = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key><string>%s</string>
	<key>ProgramArguments</key><array><string>%s</string><string>serve</string></array>
	<key>RunAtLoad</key><true/>
	<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
	<key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
`

// agent is its label to launchd.
func ( program Program ) agent() ( label string ) {
	label = "org.checkinserver." + program.ID
	return
}

func ( program Program ) agentPath() ( path string , err error ) {
	home , err := os.UserHomeDir()
	path = filepath.Join( home , "Library" , "LaunchAgents" , program.agent() + ".plist" )
	return
}

func domain() ( name string ) {
	name = fmt.Sprintf( "gui/%d" , os.Getuid() )
	return
}

func ( program Program ) Start() ( err error ) {
	if err = program.Remove(); err != nil { return }
	path , err := program.agentPath()
	if err != nil { return }
	if err = os.MkdirAll( filepath.Dir( path ) , 0o755 ); err != nil { return }
	var quoted bytes.Buffer
	if err = xml.EscapeText( &quoted , []byte( program.Path ) ); err != nil { return }
	if err = os.WriteFile( path , []byte( fmt.Sprintf( agentFile , program.agent() , quoted.String() ) ) , 0o644 ); err != nil { return }
	_ , err = run( "launchctl" , "bootstrap" , domain() , path )
	return
}

func ( program Program ) Remove() ( err error ) {
	path , err := program.agentPath()
	if err != nil { return }
	if _ , missing := run( "launchctl" , "print" , domain() + "/" + program.agent() ); missing == nil {
		// It may say it is still stopping, which is fine.
		if _ , err = run( "launchctl" , "bootout" , domain() + "/" + program.agent() ); err != nil && strings.Contains( err.Error() , "in progress" ) { err = nil }
		if err != nil { return }
	}
	if err = os.Remove( path ); os.IsNotExist( err ) { err = nil }
	return
}

// The icon, in the user's Applications.
const launcherPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleName</key><string>%s</string>
	<key>CFBundleIdentifier</key><string>%s.open</string>
	<key>CFBundleExecutable</key><string>open</string>
	<key>CFBundlePackageType</key><string>APPL</string>
	<key>LSUIElement</key><true/>
</dict>
</plist>
`

func ( program Program ) iconPath() ( path string , err error ) {
	home , err := os.UserHomeDir()
	path = filepath.Join( home , "Applications" , program.Name + ".app" )
	return
}

func ( program Program ) MakeIcon() ( err error ) {
	path , err := program.iconPath()
	if err != nil { return }
	if err = os.RemoveAll( path ); err != nil { return }
	inside := filepath.Join( path , "Contents" , "MacOS" )
	if err = os.MkdirAll( inside , 0o755 ); err != nil { return }
	if err = os.WriteFile( filepath.Join( path , "Contents" , "Info.plist" ) , []byte( fmt.Sprintf( launcherPlist , program.Name , program.agent() ) ) , 0o644 ); err != nil { return }
	script := "#!/bin/sh\nexec '" + strings.ReplaceAll( program.Path , "'" , `'\''` ) + "' open\n"
	err = os.WriteFile( filepath.Join( inside , "open" ) , []byte( script ) , 0o755 )
	return
}

func ( program Program ) RemoveIcon() ( err error ) {
	path , err := program.iconPath()
	if err != nil { return }
	err = os.RemoveAll( path )
	return
}

func OpenBrowser( address string ) ( err error ) {
	_ , err = run( "open" , address )
	return
}

// Relaunch starts the newer copy: launchd starts it again when it ends with
// a failure (KeepAlive above).
func ( program Program ) Relaunch() ( err error ) {
	log.Print( "starting the newer copy" )
	os.Exit( 75 )
	return
}
