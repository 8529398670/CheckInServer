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

// The layout, in inches of a tag that reads 4 wide and 2.25 high. On any other
// size it is scaled to fit, in the middle. The name is over the band, which holds
// the logo, the pickup code or both.
const (
	baseWidth  = 4.0
	baseHeight = 2.25
	sideMargin = 0.1
	// The largest a name gets, 40 points.
	mainSize = 40.0 / pointsPerInch
	// The most the smaller text is of the name over it.
	extraShare = 0.4
	// Where letters stand is half their size below the first, for a name alone,
	// and half above the others, for a name with smaller text under it.
	aloneAt = 0.4625
	mainAt  = 0.84375
	extraAt = 1.09375
	// The middle and the size of the band, and of the logo in it.
	bandAt     = 1.575
	logoAt     = 2.05
	logoWidth  = 1.875
	logoHeight = 0.975
	// With both, the logo is in the middle of the left half, the code of the right.
	leftAt    = 1.05
	rightAt   = 2.95
	halfWidth = 1.85
	// Without a band the names have its room as well, and can be this much larger.
	noBandScale = 2.0
	// Of the band's height, how much the code's letters take, and from its middle
	// down to where they stand.
	codeShare = 0.85
	baseShare = 0.28
	// How much of a size a capital letter is high.
	capShare = 0.7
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

// layout is where everything goes on a tag of width by height. measure answers
// how wide text is at a size of 1.
func layout( tag Tag , width float64 , height float64 , logo bool , measure func( string ) float64 ) ( lines []words , picture box ) {
	scale := math.Min( width / baseWidth , height / baseHeight )
	left , top := ( width - baseWidth * scale ) / 2 , ( height - baseHeight * scale ) / 2
	wide := width - 2 * sideMargin * scale
	fit := func( text string , room float64 , most float64 ) float64 { return math.Min( most , room / math.Max( measure( text ) , 0.001 ) ) }
	names := scale
	if logo == false && tag.Code == "" { names *= noBandScale }
	main := fit( tag.Main , wide , mainSize * names )
	switch {
	case tag.Main != "" && tag.Extra == "":
		lines = append( lines , words{ text: tag.Main , size: main , x: width / 2 , y: top + aloneAt * names + main / 2 } )
	case tag.Extra != "":
		extra := fit( tag.Extra , wide , main * extraShare )
		if tag.Main != "" { lines = append( lines , words{ text: tag.Main , size: main , x: width / 2 , y: top + mainAt * names - main / 2 } ) }
		lines = append( lines , words{ text: tag.Extra , size: extra , x: width / 2 , y: top + extraAt * names - extra / 2 } )
	}
	// Without a band they go in the middle.
	if logo == false && tag.Code == "" && len( lines ) > 0 {
		first , last := lines[ 0 ] , lines[ len( lines ) - 1 ]
		down := height / 2 - ( first.y - first.size * capShare + last.y ) / 2
		for at := range lines { lines[ at ].y += down }
	}
	logo_at , logo_wide , code_at , code_wide := left + logoAt * scale , logoWidth * scale , width / 2 , wide
	if logo && tag.Code != "" {
		logo_at , logo_wide = left + leftAt * scale , halfWidth * scale
		code_at , code_wide = left + rightAt * scale , halfWidth * scale
	}
	if logo { picture = box{ x: logo_at - logo_wide / 2 , y: top + ( bandAt - logoHeight / 2 ) * scale , width: logo_wide , height: logoHeight * scale } }
	if tag.Code != "" {
		size := fit( tag.Code , code_wide , logoHeight * codeShare * scale )
		lines = append( lines , words{ text: tag.Code , size: size , x: code_at , y: top + bandAt * scale + size * baseShare } )
	}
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
