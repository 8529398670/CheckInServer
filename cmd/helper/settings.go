package main

import (
	rand "crypto/rand"
	json "encoding/json"
	fmt "fmt"
	url "net/url"
	os "os"
	filepath "path/filepath"
	slices "slices"
	strings "strings"
)

// settings is settings.json, which install writes.
type settings struct {
	// Checkin is the app's server, as an origin.
	Checkin string `json:"checkin"`
	// Secret lets a newer copy stop this one. No web page knows it.
	Secret string `json:"secret"`
	// Token is this helper's token from the app (POST
	// /api/helper/register), which fetches its updates and nothing else.
	Token string `json:"token,omitempty"`
}

func settingsPath( folder string ) ( path string ) {
	path = filepath.Join( folder , "settings.json" )
	return
}

func readSettings( folder string ) ( found settings , err error ) {
	content , err := os.ReadFile( settingsPath( folder ) )
	if err != nil { return }
	err = json.Unmarshal( content , &found )
	return
}

func saveSettings( folder string , kept settings ) ( err error ) {
	content , err := json.MarshalIndent( kept , "" , "  " )
	if err != nil { return }
	path := settingsPath( folder )
	if err = os.WriteFile( path + ".new" , append( content , '\n' ) , 0o600 ); err != nil { return }
	err = os.Rename( path + ".new" , path )
	return
}

// newSettings is a fresh settings.json for checkin.
func newSettings( checkin string ) ( made settings ) {
	made = settings{ Checkin: checkin , Secret: rand.Text() }
	return
}

// checkinOrigin is an address as a browser sends it in Origin: no path, and no
// port that goes without saying. Only this computer may be without https.
func checkinOrigin( address string ) ( origin string , err error ) {
	parsed , err := url.Parse( strings.TrimSpace( address ) )
	if err != nil { return }
	host := strings.ToLower( parsed.Hostname() )
	local := parsed.Scheme == "http" && slices.Contains( []string{ "localhost" , "127.0.0.1" } , host )
	if host == "" || ( parsed.Scheme != "https" && local == false ) || parsed.User != nil {
		err = fmt.Errorf( "%q is not an address like https://checkin.example.org" , address )
		return
	}
	origin = parsed.Scheme + "://" + host
	if port := parsed.Port(); port != "" && port != map[string]string{ "https": "443" , "http": "80" }[ parsed.Scheme ] { origin += ":" + port }
	return
}
