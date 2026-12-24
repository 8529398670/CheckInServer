// Package tag draws name tags, as a PDF or as the printer's own dots, in
// memory.
//
// The browser sends the words (static/js/checkin/printer.js), and draws the
// same layout for the screen and its own print window: static/js/checkin/tag.js.
// Change both together.
package tag

import (
	bytes "bytes"
	base64 "encoding/base64"
	errors "errors"
	image "image"
	color "image/color"
	draw "image/draw"
	png "image/png"
	math "math"
	strings "strings"

	gofpdf "github.com/jung-kurt/gofpdf"
)

// Tag is one label, as it reads.
type Tag struct {
	Main  string `json:"main" jsonschema:"maxLength=400" jsonschema_description:"The large text."`
	Extra string `json:"extra" jsonschema:"maxLength=2000" jsonschema_description:"Smaller text under it: names, with a comma and a space between them."`
	Code  string `json:"code" jsonschema:"maxLength=40" jsonschema_description:"The pickup code, or empty."`
}

// Look is what every tag of an order has in common: the label's size in
// inches, how far the tag is turned on it, counterclockwise, and a picture.
type Look struct {
	Width    float64
	Height   float64
	Rotation int
	Logo     image.Image
}

// Shares of the smaller side, and of the room inside the margins.
const (
	marginShare = 0.06
	logoShare   = 0.3
	logoGap     = 0.04
	codeShare   = 0.24
	extraShare  = 0.28
	// Of the room for a line, how much its letters take: accents and tails
	// stay inside.
	lineShare = 0.85
	// From the middle of a line down to where its letters stand.
	baseShare = 0.28
)

// A logo this large is more than any label shows.
const maxLogoSide = 4096

const logoStart = "data:image/png;base64,"

var errLogo = errors.New( "the logo cannot be read" )

// ReadLogo reads the picture Check-In Settings keeps, a PNG as a data:
// address. Empty is no logo.
func ReadLogo( address string ) ( logo image.Image , err error ) {
	if address == "" { return }
	encoded , ok := strings.CutPrefix( address , logoStart )
	content , failed := base64.StdEncoding.DecodeString( encoded )
	if ok == false || failed != nil {
		err = errLogo
		return
	}
	size , failed := png.DecodeConfig( bytes.NewReader( content ) )
	if failed != nil || size.Width < 1 || size.Height < 1 || size.Width > maxLogoSide || size.Height > maxLogoSide {
		err = errLogo
		return
	}
	read , failed := png.Decode( bytes.NewReader( content ) )
	if failed != nil {
		err = errLogo
		return
	}
	// On white, as the label is: neither canvas has to know of transparency.
	bounds := read.Bounds()
	flat := image.NewRGBA( image.Rect( 0 , 0 , bounds.Dx() , bounds.Dy() ) )
	draw.Draw( flat , flat.Bounds() , image.NewUniform( color.White ) , image.Point{} , draw.Src )
	draw.Draw( flat , flat.Bounds() , read , bounds.Min , draw.Over )
	logo = flat
	return
}

// box is a place on the tag, in inches.
type box struct { x , y , width , height float64 }

// words is one line of text: its size and place in inches. x is its middle,
// and y where its letters stand.
type words struct {
	text string
	size float64
	x , y float64
}

// reading is the tag's own size, from that of the label.
func ( look Look ) reading() ( width float64 , height float64 ) {
	width , height = look.Width , look.Height
	if look.Rotation == 90 || look.Rotation == 270 { width , height = height , width }
	return
}

// halves splits a list of names into two lines as even as can be, or answers
// nil for one name.
func halves( text string , measure func( string ) float64 ) ( best []string ) {
	names := strings.Split( text , ", " )
	wide := func( lines []string ) float64 { return math.Max( measure( lines[ 0 ] ) , measure( lines[ 1 ] ) ) }
	for at := 1; at < len( names ); at++ {
		each := []string{ strings.Join( names[ :at ] , ", " ) + "," , strings.Join( names[ at: ] , ", " ) }
		if best == nil || wide( each ) < wide( best ) { best = each }
	}
	return
}

// layout is where everything goes on a tag of width by height. measure answers
// how wide text is at a size of 1.
func layout( tag Tag , width float64 , height float64 , logo bool , measure func( string ) float64 ) ( lines []words , picture box ) {
	margin := math.Min( width , height ) * marginShare
	wide , high := width - 2 * margin , height - 2 * margin
	bottom := height - margin
	// Lines in a box of this height that ends at bottom, all in the largest
	// size that fits.
	block := func( texts []string , room float64 ) {
		each := room / float64( len( texts ) )
		size := each * lineShare
		for _ , text := range texts { size = math.Min( size , wide / math.Max( measure( text ) , 0.001 ) ) }
		for at , text := range texts {
			lines = append( lines , words{ text: text , size: size , x: width / 2 , y: bottom - room + each * ( float64( at ) + 0.5 ) + size * baseShare } )
		}
		bottom -= room
	}
	if logo {
		picture = box{ x: margin , y: bottom - high * logoShare , width: wide , height: high * logoShare }
		bottom -= high * ( logoShare + logoGap )
	}
	if tag.Code != "" { block( []string{ tag.Code } , high * codeShare ) }
	if tag.Extra != "" {
		room := ( bottom - margin ) * extraShare
		texts := []string{ tag.Extra }
		if two := halves( tag.Extra , measure ); two != nil {
			split := room / 2 * lineShare
			for _ , text := range two { split = math.Min( split , wide / math.Max( measure( text ) , 0.001 ) ) }
			if split > wide / math.Max( measure( tag.Extra ) , 0.001 ) { texts = two }
		}
		block( texts , room )
	}
	if tag.Main != "" { block( []string{ tag.Main } , bottom - margin ) }
	return
}

// paint draws one tag, as it reads.
func paint( on canvas , text *writer , tag Tag , look Look ) ( err error ) {
	text.on = on
	// One font for the names, whatever letters each of them has.
	text.prefer( tag.Main + tag.Extra )
	width , height := look.reading()
	lines , picture := layout( tag , width , height , look.Logo != nil , func( each string ) float64 { return text.shape( each ).width( pointsPerInch ) } )
	if look.Logo != nil {
		size := look.Logo.Bounds().Size()
		scale := math.Min( picture.width / float64( size.X ) , picture.height / float64( size.Y ) )
		wide , high := float64( size.X ) * scale , float64( size.Y ) * scale
		if err = on.picture( look.Logo , box{ x: picture.x + ( picture.width - wide ) / 2 , y: picture.y + ( picture.height - high ) / 2 , width: wide , height: high } ); err != nil { return }
	}
	for _ , each := range lines {
		shaped , points := text.shape( each.text ) , each.size * pointsPerInch
		text.write( shaped , points , each.x - shaped.width( points ) / 2 , each.y )
	}
	return
}

// PDF draws tags in the middle of paper, one on each page. They are smaller
// when the paper is.
func PDF( look Look , paperWidth float64 , paperHeight float64 , tags []Tag ) ( content []byte , err error ) {
	pdf := gofpdf.NewCustom( &gofpdf.InitType{ UnitStr: "in" , Size: gofpdf.SizeType{ Wd: paperWidth , Ht: paperHeight } } )
	pdf.SetMargins( 0 , 0 , 0 )
	pdf.SetAutoPageBreak( false , 0 )
	text , err := newWriter()
	if err != nil { return }
	scale := math.Min( 1 , math.Min( paperWidth / look.Width , paperHeight / look.Height ) )
	x , y := map[int]float64{ 180: look.Width , 270: look.Width }[ look.Rotation ] , map[int]float64{ 90: look.Height , 180: look.Height }[ look.Rotation ]
	for _ , each := range tags {
		pdf.AddPage()
		pdf.TransformBegin()
		pdf.TransformTranslate( ( paperWidth - look.Width * scale ) / 2 , ( paperHeight - look.Height * scale ) / 2 )
		pdf.TransformScale( scale * 100 , scale * 100 , 0 , 0 )
		pdf.TransformTranslate( x , y )
		pdf.TransformRotate( float64( look.Rotation ) , 0 , 0 )
		err = paint( pdfCanvas{ pdf } , text , each , look )
		pdf.TransformEnd()
		if err != nil { return }
	}
	var out bytes.Buffer
	if err = pdf.Output( &out ); err != nil { return }
	content = out.Bytes()
	return
}

// Dots draws tags on pages of width by height inches for a printer with this
// many dots to an inch across and down, and gives them to use one at a time.
func Dots( look Look , width float64 , height float64 , across float64 , down float64 , tags []Tag , use func( *image.Gray ) error ) ( err error ) {
	text , err := newWriter()
	if err != nil { return }
	scale := math.Min( 1 , math.Min( width / look.Width , height / look.Height ) )
	for _ , each := range tags {
		page := newDotCanvas( int( width * across ) , int( height * down ) , look )
		page.across , page.down = scale * across , scale * down
		page.left , page.top = ( width - look.Width * scale ) / 2 * across , ( height - look.Height * scale ) / 2 * down
		if err = paint( page , text , each , look ); err != nil { return }
		if err = use( page.finish() ); err != nil { return }
	}
	return
}
