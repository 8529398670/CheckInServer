package printing

import (
	testing "testing"
)

// A pinned printer is found again after it is renamed, and a guess is not made.
func TestAPinFindsItsPrinter( t *testing.T ) {
	zebra := Printer{ Name: "ZDesigner ZD421-203dpi" , Model: "ZDesigner ZD421-203dpi ZPL" , ids: []string{ `USBPRINT\ZEBRA_TECHNOLOGIESZTC_ZD421\7&1A2B&0&USB001` } }
	office := Printer{ Name: "Office" , Model: "HP LaserJet" , ids: []string{ "usb://HP/LaserJet?serial=A1" } }
	pin := pinOf( zebra )
	renamed := zebra
	renamed.Name = "ZDesigner ZD421-203dpi (Copy 1)"
	sameModel := Printer{ Name: "Second Zebra" , Model: zebra.Model , ids: []string{ "other" } }
	cases := []struct {
		about string
		list  []Printer
		pin   string
		want  string
	}{
		{ "as it was" , []Printer{ office , zebra } , pin , zebra.Name },
		{ "renamed" , []Printer{ office , renamed } , pin , renamed.Name },
		{ "renamed, beside another of its model" , []Printer{ sameModel , renamed } , pin , renamed.Name },
		{ "replaced by one of its model" , []Printer{ office , sameModel } , pin , sameModel.Name },
		{ "gone" , []Printer{ office } , pin , "" },
		{ "a bare name" , []Printer{ office , zebra } , "Office" , "Office" },
		{ "an unknown name" , []Printer{ office } , "Labels" , "" },
	}
	for _ , each := range cases {
		found , ok := pinnedIn( each.list , each.pin )
		if ok != ( each.want != "" ) || found.Name != each.want { t.Errorf( "%s: found %q (%v), want %q" , each.about , found.Name , ok , each.want ) }
	}
	// A printer and its fax queue, on one device: the printer is found again.
	queue := Printer{ Name: "Brother" , Model: "Brother MFC" , ids: []string{ "urn:uuid:1" , "dnssd://Brother" } }
	fax := Printer{ Name: "Brother Fax" , Model: "Brother MFC" , ids: []string{ "urn:uuid:2" , "dnssd://Brother" } }
	moved := queue
	moved.Name = "Brother (2)"
	if found , _ := pinnedIn( []Printer{ fax , moved } , pinOf( queue ) ); found.Name != moved.Name { t.Errorf( "found %q, not the renamed printer" , found.Name ) }
	// Two of its model and neither its marks nor its name: no guess.
	twin := sameModel
	twin.Name = "Third Zebra"
	if found , ok := pinnedIn( []Printer{ sameModel , twin } , pin ); ok { t.Errorf( "guessed %q" , found.Name ) }
}

// A network printer renamed on the network gets a new queue from the computer,
// with a new name, uuid and address: the uuid it announces finds it again.
func TestARenamedNetworkPrinterIsFoundAgain( t *testing.T ) {
	before := Printer{ Name: "Brother_MFC_J4535DW" , Model: "Brother MFC-J4535DW-AirPrint" , Serial: "uuid:e3248000" , ids: []string{ "urn:uuid:1" , "dnssd://Brother%20MFC._ipps._tcp.local./?uuid=e3248000" , "uuid:e3248000" } }
	after := Printer{ Name: "_4BARCODE_4B_2054N" , Model: before.Model , Serial: before.Serial , ids: []string{ "urn:uuid:2" , "dnssd://_4BARCODE_4B_2054N._ipps._tcp.local./?uuid=e3248000" , "uuid:e3248000" } }
	other := Printer{ Name: "Second Brother" , Model: before.Model , Serial: "uuid:ffff" , ids: []string{ "urn:uuid:3" , "uuid:ffff" } }
	if found , ok := pinnedIn( []Printer{ other , after } , pinOf( before ) ); ok == false || found.Name != after.Name { t.Errorf( "found %q (%v)" , found.Name , ok ) }
}
