package tag

import (
	bytes "bytes"
	image "image"
	png "image/png"
	math "math"

	gofpdf "github.com/jung-kurt/gofpdf"
	scale "golang.org/x/image/draw"
	vector "golang.org/x/image/vector"
)

// canvas is what a tag is drawn on, in inches of the tag as it reads: a page of
// a PDF for CUPS, or the printer's own dots for Windows. It does the turning.
type canvas interface {
	MoveTo( x float64 , y float64 )
	LineTo( x float64 , y float64 )
	CurveTo( ax float64 , ay float64 , x float64 , y float64 )
	CurveBezierCubicTo( ax float64 , ay float64 , bx float64 , by float64 , x float64 , y float64 )
	ClosePath()
	// fill ends an outline.
	fill()
	picture( source image.Image , at box ) error
}

type pdfCanvas struct { *gofpdf.Fpdf }

func ( page pdfCanvas ) fill() { page.DrawPath( "F" ) }

func ( page pdfCanvas ) picture( source image.Image , at box ) ( err error ) {
	// The PDF library does not take every kind of PNG. This is one it does.
	var content bytes.Buffer
	if err = png.Encode( &content , source ); err != nil { return }
	options := gofpdf.ImageOptions{ ImageType: "PNG" }
	page.RegisterImageOptionsReader( "logo" , options , &content )
	page.ImageOptions( "logo" , at.x , at.y , at.width , at.height , false , options , 0 , "" )
	err = page.Error()
	return
}

// dotCanvas draws in black and white only. A label printer has nothing else,
// and its driver would make specks of the grey at an edge.
type dotCanvas struct {
	page *image.Gray
	// outlines are all filled at once, by finish.
	outlines *vector.Rasterizer
	look     Look
	// Dots to an inch of the label, and where the label starts.
	across , down float64
	left , top    float64
}

func newDotCanvas( wide int , high int , look Look ) ( made *dotCanvas ) {
	made = &dotCanvas{ page: image.NewGray( image.Rect( 0 , 0 , wide , high ) ) , outlines: vector.NewRasterizer( wide , high ) , look: look }
	scale.Draw( made.page , made.page.Bounds() , image.White , image.Point{} , scale.Src )
	return
}

// dot is where a place on the tag is on the page.
func ( page *dotCanvas ) dot( x float64 , y float64 ) ( across float64 , down float64 ) {
	switch page.look.Rotation {
	case 90: x , y = y , page.look.Height - x
	case 180: x , y = page.look.Width - x , page.look.Height - y
	case 270: x , y = page.look.Width - y , x
	}
	across , down = page.left + x * page.across , page.top + y * page.down
	return
}

func ( page *dotCanvas ) at( x float64 , y float64 ) ( across float32 , down float32 ) {
	right , under := page.dot( x , y )
	across , down = float32( right ) , float32( under )
	return
}

func ( page *dotCanvas ) MoveTo( x float64 , y float64 ) { page.outlines.MoveTo( page.at( x , y ) ) }

func ( page *dotCanvas ) LineTo( x float64 , y float64 ) { page.outlines.LineTo( page.at( x , y ) ) }

func ( page *dotCanvas ) CurveTo( ax float64 , ay float64 , x float64 , y float64 ) {
	a_across , a_down := page.at( ax , ay )
	across , down := page.at( x , y )
	page.outlines.QuadTo( a_across , a_down , across , down )
}

func ( page *dotCanvas ) CurveBezierCubicTo( ax float64 , ay float64 , bx float64 , by float64 , x float64 , y float64 ) {
	a_across , a_down := page.at( ax , ay )
	b_across , b_down := page.at( bx , by )
	across , down := page.at( x , y )
	page.outlines.CubeTo( a_across , a_down , b_across , b_down , across , down )
}

func ( page *dotCanvas ) ClosePath() { page.outlines.ClosePath() }

func ( page *dotCanvas ) fill() {}

func ( page *dotCanvas ) picture( source image.Image , at box ) ( err error ) {
	ax , ay := page.dot( at.x , at.y )
	bx , by := page.dot( at.x + at.width , at.y + at.height )
	whole := func( place float64 ) int { return int( math.Round( place ) ) }
	// image.Rect puts the corners in order.
	area := image.Rect( whole( ax ) , whole( ay ) , whole( bx ) , whole( by ) )
	turned := rotated( source , page.look.Rotation )
	scale.CatmullRom.Scale( page.page , area , turned , turned.Bounds() , scale.Src , nil )
	return
}

// rotated turns a picture counterclockwise.
func rotated( source image.Image , rotation int ) ( turned image.Image ) {
	size := source.Bounds().Size()
	wide , high := size.X , size.Y
	if rotation == 90 || rotation == 270 { wide , high = high , wide }
	made := image.NewRGBA( image.Rect( 0 , 0 , wide , high ) )
	for y := range size.Y {
		for x := range size.X {
			across , down := x , y
			switch rotation {
			case 90: across , down = y , size.X - 1 - x
			case 180: across , down = size.X - 1 - x , size.Y - 1 - y
			case 270: across , down = size.Y - 1 - y , x
			}
			made.Set( across , down , source.At( source.Bounds().Min.X + x , source.Bounds().Min.Y + y ) )
		}
	}
	turned = made
	return
}

// lightest is the palest grey that becomes black. It is past the middle, or a
// logo's thin letters would have gaps at 203 dots to an inch.
const lightest = 184

// finish fills the outlines, and makes every dot black or white.
func ( page *dotCanvas ) finish() ( done *image.Gray ) {
	page.outlines.Draw( page.page , page.page.Bounds() , image.Black , image.Point{} )
	for at , each := range page.page.Pix {
		page.page.Pix[ at ] = 0
		if each > lightest { page.page.Pix[ at ] = 0xff }
	}
	done = page.page
	return
}
