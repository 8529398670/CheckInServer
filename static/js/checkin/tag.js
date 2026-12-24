// A name tag, drawn as a picture for the screen and for the browser's own print
// window. The same layout as server/printing/tag/tag.go: change both together.
//
// Everything is in inches of the tag as it is read. rotation turns that on the
// label, counterclockwise, as the label comes out of the printer.
const CheckinTag = {
  // Points, 72 to an inch.
  INCH: 72,
  FONT: "'Comic Neue', 'Noto Sans', system-ui, sans-serif",
  // The layout, in inches of a tag that reads 4 wide and 2.25 high. On any other
  // size it is scaled to fit, in the middle. The name is over the band, which
  // holds the logo, the pickup code or both.
  WIDTH: 4,
  HEIGHT: 2.25,
  MARGIN: 0.1,
  // The largest a name gets, 40 points.
  MAIN: 40 / 72,
  // The most the smaller text is of the name over it.
  EXTRA: 0.4,
  // Where letters stand is half their size below the first, for a name alone, and
  // half above the others, for a name with smaller text under it.
  ALONE_AT: 0.4625,
  MAIN_AT: 0.84375,
  EXTRA_AT: 1.09375,
  // The middle and the size of the band, and of the logo in it.
  BAND_AT: 1.575,
  LOGO_AT: 2.05,
  LOGO_WIDTH: 1.875,
  LOGO_HEIGHT: 0.975,
  // With both, the logo is in the middle of the left half, the code of the right.
  LEFT_AT: 1.05,
  RIGHT_AT: 2.95,
  HALF: 1.85,
  // Without a band the names have its room as well, and can be this much larger.
  NO_BAND: 2,
  // Of the band's height, how much the code's letters take, and from its middle
  // down to where they stand.
  CODE: 0.85,
  BASE: 0.28,
  // How much of a size a capital letter is high.
  CAPITAL: 0.7,

  // How wide text is at a size of 1.
  measure( text ) {
    if ( !this.context ) this.context = document.createElement( "canvas" ).getContext( "2d" );
    this.context.font = "1000px " + this.FONT;
    return this.context.measureText( text ).width / 1000;
  },

  // The font has to be there before anything is measured.
  ready() { return document.fonts.load( "20px 'Comic Neue'" ).catch( () => [] ); },

  // Where everything goes: { width , height , lines: [ { text , size , x , y } ] ,
  // logo: { x , y , width , height } | null }. A size is in inches.
  layout( { main , extra = "" , code = "" } , { width , height , logo } , measure ) {
    const scale = Math.min( width / this.WIDTH , height / this.HEIGHT );
    const left = ( width - this.WIDTH * scale ) / 2 , top = ( height - this.HEIGHT * scale ) / 2;
    const wide = width - 2 * this.MARGIN * scale;
    const fit = ( text , room , most ) => Math.min( most , room / Math.max( measure( text ) , 0.001 ) );
    const names = scale * ( logo || code ? 1 : this.NO_BAND );
    const lines = [];
    const size = fit( main , wide , this.MAIN * names );
    if ( main ) lines.push( { text: main , size: size , x: width / 2 , y: top + ( extra ? this.MAIN_AT * names - size / 2 : this.ALONE_AT * names + size / 2 ) } );
    if ( extra ) {
      const small = fit( extra , wide , size * this.EXTRA );
      lines.push( { text: extra , size: small , x: width / 2 , y: top + this.EXTRA_AT * names - small / 2 } );
    }
    // Without a band they go in the middle.
    if ( !logo && !code && lines.length ) {
      const down = height / 2 - ( lines[ 0 ].y - lines[ 0 ].size * this.CAPITAL + lines.at( -1 ).y ) / 2;
      lines.forEach( ( line ) => { line.y += down; } );
    }
    const both = Boolean( logo && code );
    const picture_wide = ( both ? this.HALF : this.LOGO_WIDTH ) * scale;
    const picture = logo ? { x: left + ( both ? this.LEFT_AT : this.LOGO_AT ) * scale - picture_wide / 2 , y: top + ( this.BAND_AT - this.LOGO_HEIGHT / 2 ) * scale , width: picture_wide , height: this.LOGO_HEIGHT * scale } : null;
    if ( code ) {
      const large = fit( code , both ? this.HALF * scale : wide , this.LOGO_HEIGHT * this.CODE * scale );
      lines.push( { text: code , size: large , x: both ? left + this.RIGHT_AT * scale : width / 2 , y: top + this.BAND_AT * scale + large * this.BASE } );
    }
    return { width: width , height: height , lines: lines , logo: picture };
  },

  // The tag's own size, from that of the label.
  reading( { width , height , rotation } ) {
    return rotation === "90" || rotation === "270" ? { width: height , height: width } : { width: width , height: height };
  },

  node( name , attrs , text ) {
    const made = document.createElementNS( "http://www.w3.org/2000/svg" , name );
    Object.entries( attrs ).forEach( ( [ key , value ] ) => made.setAttribute( key , value ) );
    if ( text !== undefined ) made.textContent = text;
    return made;
  },

  // A tag as it is read, in points: an <svg> group.
  group( tag , look ) {
    const { INCH } = this;
    const { lines , logo } = this.layout( tag , { ...this.reading( look ) , logo: look.logo } , ( text ) => this.measure( text ) );
    const group = this.node( "g" , {} );
    lines.forEach( ( { text , size , x , y } ) => group.append( this.node( "text" , { x: x * INCH , y: y * INCH , "font-size": size * INCH , "text-anchor": "middle" } , text ) ) );
    if ( logo ) group.append( this.node( "image" , { x: logo.x * INCH , y: logo.y * INCH , width: logo.width * INCH , height: logo.height * INCH , preserveAspectRatio: "xMidYMid meet" , href: look.logo } ) );
    return group;
  },

  svg( width , height , inside ) {
    const svg = this.node( "svg" , { viewBox: "0 0 " + width * this.INCH + " " + height * this.INCH , "font-family": this.FONT } );
    svg.append( inside );
    return svg;
  },

  // For the screen, the way it is read.
  preview( tag , look ) {
    const { width , height } = this.reading( look );
    const svg = this.svg( width , height , this.group( tag , look ) );
    svg.setAttribute( "class" , "checkin-tag" );
    svg.setAttribute( "role" , "img" );
    svg.setAttribute( "aria-label" , [ tag.main , tag.extra , tag.code ].filter( Boolean ).join( ", " ) );
    return svg;
  },

  // For paper, turned as the label needs it.
  page( tag , look ) {
    const { width , height , rotation } = look;
    const group = this.group( tag , look );
    const [ x , y ] = { 0: [ 0 , 0 ] , 90: [ 0 , height ] , 180: [ width , height ] , 270: [ width , 0 ] }[ rotation ];
    group.setAttribute( "transform" , "translate( " + x * this.INCH + " " + y * this.INCH + " ) rotate( " + -Number( rotation ) + " )" );
    const svg = this.svg( width , height , group );
    svg.style.width = width + "in";
    svg.style.height = height + "in";
    return svg;
  },
};
