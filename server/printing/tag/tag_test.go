package tag

import (
	bytes "bytes"
	base64 "encoding/base64"
	image "image"
	color "image/color"
	png "image/png"
	slices "slices"
	strings "strings"
	testing "testing"
)

// Letters in the middle of a word join on both sides (coverage.go).
func TestArabicForms( t *testing.T ) {
	text , err := newWriter()
	if err != nil { t.Fatal( err ) }
	for word , want := range map[string]string{ "منتج": "uni066E.medi" , "بيت": "uni066E.medi.wide" } {
		text.prefer( word )
		names := []string{}
		for _ , run := range text.shape( word ).runs {
			for _ , glyph := range run.Glyphs { names = append( names , run.Face.GlyphName( glyph.GlyphID ) ) }
		}
		if slices.Contains( names , want ) == false { t.Errorf( "%s: no %s in %v" , word , want , names ) }
	}
}

// halfLogo is black on its left half and clear on its right.
func halfLogo( t *testing.T ) ( address string ) {
	t.Helper()
	drawn := image.NewNRGBA( image.Rect( 0 , 0 , 80 , 40 ) )
	for y := range 40 {
		for x := range 40 { drawn.Set( x , y , color.Black ) }
	}
	var content bytes.Buffer
	if err := png.Encode( &content , drawn ); err != nil { t.Fatal( err ) }
	address = logoStart + base64.StdEncoding.EncodeToString( content.Bytes() )
	return
}

func TestReadLogo( t *testing.T ) {
	if logo , err := ReadLogo( "" ); logo != nil || err != nil { t.Errorf( "none: %v %v" , logo , err ) }
	if logo , err := ReadLogo( halfLogo( t ) ); err != nil || logo.At( 79 , 0 ) != ( color.RGBA{ 255 , 255 , 255 , 255 } ) { t.Errorf( "clear is not white: %v" , err ) }
	for _ , wrong := range []string{ "https://example.org/logo.png" , "data:image/svg+xml;base64,AAAA" , logoStart + "AAAA" , logoStart + "!" , "/etc/passwd" } {
		if _ , err := ReadLogo( wrong ); err == nil { t.Errorf( "%s was read" , wrong ) }
	}
}

// The same numbers as tag.js gives (scripts/check_rules.js).
func TestLayout( t *testing.T ) {
	measure := func( text string ) float64 { return float64( len( []rune( text ) ) ) * 0.5 }
	lines , _ := layout( Tag{ Main: "Lee" , Extra: "Ana, Ben, Christopher, Dee" } , 2.25 , 4 , false , measure )
	texts := []string{}
	for _ , each := range lines { texts = append( texts , each.text ) }
	if got := strings.Join( texts , "|" ); got != "Ana, Ben,|Christopher, Dee|Lee" { t.Error( got ) }
	for _ , size := range [][2]float64{ { 4 , 2.25 } , { 2.25 , 4 } , { 3.5 , 1.1 } , { 0.5 , 0.5 } } {
		for _ , each := range []Tag{ { Main: "Al" } , { Main: "Wolfeschlegelsteinhausen" , Extra: "Ana, Ben" , Code: "CDFG" } } {
			lines , _ := layout( each , size[ 0 ] , size[ 1 ] , true , measure )
			for _ , line := range lines {
				half := measure( line.text ) * line.size / 2
				if line.x - half < -1e-9 || line.x + half > size[ 0 ] + 1e-9 || line.y - line.size * 0.8 < -1e-9 || line.y + line.size * 0.25 > size[ 1 ] + 1e-9 { t.Errorf( "%v is off a label of %v" , line , size ) }
			}
		}
	}
}

func TestPDF( t *testing.T ) {
	logo , _ := ReadLogo( halfLogo( t ) )
	for _ , rotation := range []int{ 0 , 90 , 180 , 270 } {
		content , err := PDF( Look{ Width: 2.25 , Height: 4 , Rotation: rotation , Logo: logo } , 2.25 , 4 , []Tag{ { Main: "Testínez" , Extra: "Ana, Ben" , Code: "CF47" } , { Main: "Ana" } , {} } )
		if err != nil || bytes.HasPrefix( content , []byte( "%PDF" ) ) == false || bytes.Contains( content , []byte( "/Count 3" ) ) == false { t.Fatalf( "%d: %d bytes, %v" , rotation , len( content ) , err ) }
	}
}

// The logo's black half is on the left of the tag as it reads, so on another
// side of the label for each way it is turned. Nothing is grey.
func TestDots( t *testing.T ) {
	logo , _ := ReadLogo( halfLogo( t ) )
	for _ , dots := range []float64{ 203 , 300 } {
		for rotation , black := range map[int]func( image.Rectangle ) bool{
			0: func( at image.Rectangle ) bool { return at.Max.X <= int( 1.13 * dots ) + 1 && at.Min.Y > int( 2 * dots ) },
			90: func( at image.Rectangle ) bool { return at.Min.Y >= int( 1.99 * dots ) && at.Min.X > int( 1.2 * dots ) },
			180: func( at image.Rectangle ) bool { return at.Min.X >= int( 1.12 * dots ) - 1 && at.Max.Y < int( 2 * dots ) },
			270: func( at image.Rectangle ) bool { return at.Max.Y <= int( 2.01 * dots ) && at.Max.X < int( 1.1 * dots ) },
		} {
			pages := 0
			err := Dots( Look{ Width: 2.25 , Height: 4 , Rotation: rotation , Logo: logo } , 2.25 , 4 , dots , dots , []Tag{ {} , {} } , func( page *image.Gray ) ( err error ) {
				pages++
				found := image.Rectangle{}
				for y := range page.Bounds().Dy() {
					for x := range page.Bounds().Dx() {
						dot := page.GrayAt( x , y ).Y
						if dot != 0 && dot != 0xff { t.Fatalf( "%g: a grey dot" , dots ) }
						if dot == 0 { found = found.Union( image.Rect( x , y , x + 1 , y + 1 ) ) }
					}
				}
				if found.Empty() || black( found ) == false { t.Errorf( "%g dots, turned %d: the logo is at %v" , dots , rotation , found ) }
				return
			} )
			if err != nil || pages != 2 { t.Errorf( "%d pages, %v" , pages , err ) }
		}
	}
}
