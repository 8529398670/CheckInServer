//go:build !windows

package printing

import (
	context "context"
	binary "encoding/binary"
	io "io"
	net "net"
	http "net/http"
	httptest "net/http/httptest"
	slices "slices"
	testing "testing"

	tag "github.com/8529398670/CheckInServer/server/printing/tag"
)

// Printing sends the tags and cancels nothing: what waits on the printer may be
// the last family's tags, or something that is not the app's.
func TestSendCancelsNothing( t *testing.T ) {
	asked := []uint16{}
	server := httptest.NewServer( http.HandlerFunc( func( w http.ResponseWriter , r *http.Request ) {
		body , _ := io.ReadAll( r.Body )
		if len( body ) < 8 { t.Errorf( "a request of %d bytes" , len( body ) ); return }
		asked = append( asked , binary.BigEndian.Uint16( body[ 2 : 4 ] ) )
		w.Header().Set( "Content-Type" , "application/ipp" )
		_ , _ = w.Write( append( []byte{ 2 , 0 , 0 , 0 } , append( body[ 4 : 8 : 8 ] , ippEnd )... ) )
	} ) )
	defer server.Close()
	before := cups
	defer func() { cups = before }()
	cups = &http.Client{ Transport: &http.Transport{ DialContext: func( ctx context.Context , _ string , _ string ) ( net.Conn , error ) {
		return ( &net.Dialer{} ).DialContext( ctx , "tcp" , server.Listener.Addr().String() )
	} } }
	if _ , err := send( "labels" , 4 , tag.Look{ Width: 2.25 , Height: 4 , Rotation: 90 } , []tag.Tag{ { Main: "Pip" } } ); err != nil { t.Fatal( err ) }
	for _ , operation := range asked {
		if !slices.Contains( []uint16{ ippGetPrinter , ippPrintJob } , operation ) { t.Errorf( "asked for operation %#04x" , operation ) }
	}
	if !slices.Contains( asked , ippPrintJob ) { t.Error( "nothing was printed" ) }
}

// Each tag gets its own sheet, on any paper.
func TestJobSettings( t *testing.T ) {
	for _ , on := range []Paper{ { Width: 4 , Height: 6 } , { Name: "na_letter_8.5x11in" , Width: 8.5 , Height: 11 } } {
		has := map[string]attribute{}
		for _ , each := range jobSettings( 4 , on ) { has[ each.name ] = each }
		if has[ "sides" ] != ( attribute{ ippKeyword , "sides" , "one-sided" } ) { t.Errorf( "sides: %v" , has[ "sides" ] ) }
		if has[ "number-up" ] != ( attribute{ ippInteger , "number-up" , "\x00\x00\x00\x01" } ) { t.Errorf( "number-up: %v" , has[ "number-up" ] ) }
		if has[ "media" ].value != on.Name { t.Errorf( "media: %v" , has[ "media" ] ) }
	}
}
