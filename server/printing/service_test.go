package printing

import (
	errors "errors"
	math "math"
	strings "strings"
	testing "testing"

	tag "github.com/8529398670/CheckInServer/server/printing/tag"
)

func TestPrint( t *testing.T ) {
	sent := 0
	service := &Service{
		Printers: func() ( []Printer , error ) { return withPins( []Printer{ { Name: "Labels" } } ) , nil },
		Send: func( printer string , _ int , look tag.Look , tags []tag.Tag ) ( on Paper , err error ) {
			if printer != "Labels" || look.Rotation != 90 { t.Errorf( "%s %v" , printer , look ) }
			sent += len( tags )
			if tags[ 0 ].Main == "jam" { err = errors.New( "out of paper" ) }
			return
		},
	}
	good := Order{ Printer: "Labels" , Speed: 2 , Width: 2.25 , Height: 4 , Rotation: 90 , Tags: []tag.Tag{ { Main: "Ana" } , { Main: "Ben" } } }
	if printed , err := service.Print( good ); printed != 2 || sent != 2 || err != nil { t.Fatalf( "%d %d %v" , printed , sent , err ) }
	for name , each := range map[string]struct{ change func( *Order ); code string }{
		"another printer": { func( asked *Order ) { asked.Printer = "-o" } , CodeUnknown },
		"too small": { func( asked *Order ) { asked.Width = 0.4 } , CodeInvalid },
		"huge": { func( asked *Order ) { asked.Height = 4000 } , CodeInvalid },
		"no number": { func( asked *Order ) { asked.Height = math.NaN() } , CodeInvalid },
		"askew": { func( asked *Order ) { asked.Rotation = 45 } , CodeInvalid },
		"no speed": { func( asked *Order ) { asked.Speed = 0 } , CodeInvalid },
		"a logo elsewhere": { func( asked *Order ) { asked.Logo = "https://example.org/logo.png" } , CodeInvalid },
		"nothing": { func( asked *Order ) { asked.Tags = nil } , CodeInvalid },
		"too many": { func( asked *Order ) { asked.Tags = make( []tag.Tag , MaxTags + 1 ) } , CodeTooMany },
	} {
		asked := good
		each.change( &asked )
		if _ , err := service.Print( asked ); err == nil || RefusalIn( err ).Code != each.code { t.Errorf( "%s: %v" , name , err ) }
	}
	if sent != 2 { t.Errorf( "%d were sent" , sent ) }
	good.Tags = []tag.Tag{ { Main: "jam" } }
	if _ , err := service.Print( good ); err == nil || strings.Contains( RefusalIn( err ).Detail , "out of paper" ) == false { t.Errorf( "a jam: %v" , err ) }
}

func TestStatus( t *testing.T ) {
	service := &Service{ Printers: func() ( []Printer , error ) { return withPins( []Printer{ { Name: "Labels" } } ) , nil } , PaperIn: func( string ) []Paper { return []Paper{ { Width: 2.25 , Height: 4 } } } }
	status , err := service.Status( "Labels" )
	if err != nil || status.Pinned == nil || status.Pinned.Name != "Labels" || len( status.Printers[ 0 ].Paper ) != 1 { t.Errorf( "%v %v" , status , err ) }
	if status , _ = service.Status( "Other" ); status.Pinned != nil { t.Error( "a guess was made" ) }
	service.Printers = func() ( []Printer , error ) { return nil , nil }
	if status , _ = service.Status( "" ); status.Printers == nil { t.Error( "no printers is null" ) }
}
