package printing

import (
	bytes "bytes"
	binary "encoding/binary"
	os "os"
	filepath "path/filepath"
	testing "testing"

	tag "github.com/8529398670/CheckInServer/server/printing/tag"
)

// Prints through Windows itself, into a file.
func TestSpool( t *testing.T ) {
	const printer = "Microsoft Print to PDF"
	list , err := printers()
	if err != nil { t.Fatal( err ) }
	if _ , ok := pinnedIn( list , printer ); ok == false { t.Skip( "this computer does not have " + printer ) }
	path := filepath.Join( t.TempDir() , "tags.pdf" )
	if keep := os.Getenv( "CHECKIN_TAGS" ); keep != "" { path = keep }
	look := tag.Look{ Width: 2.25 , Height: 4 , Rotation: 90 }
	each := tag.Tag{ Main: "Testínez" , Extra: "Ana, Ben" , Code: "CF47" }
	on , err := spool( printer , path , look , []tag.Tag{ each , each } )
	if err != nil { t.Fatal( err ) }
	content , err := os.ReadFile( path )
	if err != nil || bytes.HasPrefix( content , []byte( "%PDF" ) ) == false { t.Errorf( "%d bytes, %v" , len( content ) , err ) }
	t.Logf( "paper %.2fx%.2f, %d bytes" , on.Width , on.Height , len( content ) )
	if _ , err = spool( "No such printer" , path , look , []tag.Tag{ each } ); err == nil { t.Error( "printed on a printer there is not" ) }
}

// A printer set to both sides is told one side, and keeps its other settings.
func TestOneSide( t *testing.T ) {
	preferences := make( []byte , preferencesLeast )
	binary.LittleEndian.PutUint32( preferences[ fieldsAt: ] , 0x2 )
	binary.LittleEndian.PutUint16( preferences[ duplexAt: ] , 2 )
	oneSide( preferences )
	if fields := binary.LittleEndian.Uint32( preferences[ fieldsAt: ] ); fields != 0x1002 { t.Errorf( "fields %x" , fields ) }
	if sides := binary.LittleEndian.Uint16( preferences[ duplexAt: ] ); sides != 1 { t.Errorf( "sides %d" , sides ) }
}
