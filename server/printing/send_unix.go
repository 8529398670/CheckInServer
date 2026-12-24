//go:build !windows

package printing

import (
	binary "encoding/binary"
	errors "errors"
	fmt "fmt"
	url "net/url"
	user "os/user"
	strings "strings"

	tag "github.com/8529398670/CheckInServer/server/printing/tag"
)

// printers are this computer's printers, as CUPS knows them.
func printers() ( list []Printer , err error ) {
	asked := []attribute{ { ippKeyword , "requested-attributes" , "printer-name" } }
	for _ , more := range []string{ "printer-uuid" , "device-uri" , "printer-make-and-model" , "printer-type" } { asked = append( asked , attribute{ ippKeyword , "" , more } ) }
	groups , err := ippAsk( cups , "http://localhost/" , ippRequest( ippGetPrinters , asked , nil , nil ) )
	// There are none at all.
	if errors.Is( err , errNotFound ) { return nil , nil }
	if err != nil { return }
	usual := ""
	if answer , failed := ippAsk( cups , "http://localhost/" , ippRequest( ippGetDefault , []attribute{ { ippKeyword , "requested-attributes" , "printer-name" } } , nil , nil ) ); failed == nil && len( values( answer , "printer-name" ) ) > 0 { usual = values( answer , "printer-name" )[ 0 ] }
	first := func( group map[string][]string , name string ) ( value string ) {
		if len( group[ name ] ) > 0 { value = group[ name ][ 0 ] }
		return
	}
	// The first group is about the answer itself.
	for _ , group := range groups {
		name := first( group , "printer-name" )
		// A fax queue shares its device with the printer: tags are not faxed.
		if name == "" || cupsFax( first( group , "printer-type" ) ) { continue }
		address := first( group , "device-uri" )
		each := Printer{ Name: name , Model: first( group , "printer-make-and-model" ) , Default: name == usual , Serial: serialIn( address ) }
		for _ , id := range []string{ first( group , "printer-uuid" ) , address , each.Serial } {
			if id != "" { each.ids = append( each.ids , id ) }
		}
		list = append( list , each )
	}
	list = withPins( list )
	return
}

// cupsFax answers whether a printer-type (an enum, sent as four bytes) has
// CUPS_PRINTER_FAX.
func cupsFax( kind string ) bool {
	return len( kind ) == 4 && binary.BigEndian.Uint32( []byte( kind ) ) & 0x40000 != 0
}

// serialIn is what in a printer's address stays when it is renamed: a USB
// printer's serial number, or the uuid a network printer announces itself
// with (dnssd://Name._ipps._tcp.local./?uuid=...). Empty for other addresses.
func serialIn( address string ) ( serial string ) {
	at , err := url.Parse( address )
	if err != nil { return }
	asked := at.Query()
	switch {
	case asked.Get( "serial" ) != "": serial = "serial:" + asked.Get( "serial" )
	case asked.Get( "uuid" ) != "": serial = "uuid:" + strings.ToLower( asked.Get( "uuid" ) )
	}
	return
}

// send prints tags through CUPS, which has the printer's driver.
func send( printer string , speed int , look tag.Look , tags []tag.Tag ) ( on Paper , err error ) {
	on = choose( loaded( printer ) , look.Width , look.Height )
	content , err := tag.PDF( look , on.Width , on.Height , tags )
	if err != nil { return }
	about := []attribute{ { ippURI , "printer-uri" , queueURI( printer ) } }
	if me , unknown := user.Current(); unknown == nil { about = append( about , attribute{ ippName , "requesting-user-name" , me.Username } ) }
	address := "http://localhost" + queuePath( printer )
	// Nothing waiting is canceled: it may be the family before this one.
	about = append( about , attribute{ ippName , "job-name" , "Name tags" } , attribute{ ippMimeType , "document-format" , "application/pdf" } )
	job := jobSettings( speed , on )
	_ , err = ippAsk( cups , address , ippRequest( ippPrintJob , about , job , content ) )
	return
}

// jobSettings are how the tags are to be printed. Each gets its own sheet,
// whatever the printer is set to: many print on both sides unless told not to.
func jobSettings( speed int , on Paper ) ( job []attribute ) {
	job = []attribute{
		{ ippName , "PrintSpeed" , fmt.Sprint( speed ) } ,
		{ ippKeyword , "sides" , "one-sided" } ,
		{ ippInteger , "number-up" , "\x00\x00\x00\x01" } ,
	}
	// Other paper than the label's is named, and the page is already its size.
	if on.Name != "" {
		job = append( job , attribute{ ippKeyword , "media" , on.Name } )
	} else { job = append( job , attribute{ ippBoolean , "fit-to-page" , "\x01" } ) }
	return
}
