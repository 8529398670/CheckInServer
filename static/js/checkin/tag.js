// A name tag, drawn as a picture for the screen and for the browser's own print
// window. The same layout as server/printing/tag/tag.go: change both together.
//
// Everything is in inches of the tag as it is read. rotation turns that on the
// label, counterclockwise, as the label comes out of the printer.
const CheckinTag = {
  // Points, 72 to an inch.
  INCH: 72,
  FONT: "'Comic Neue', 'Noto Sans', system-ui, sans-serif",
  // Shares of the smaller side, and of the room inside the margins.
  MARGIN: 0.06,
  LOGO: 0.3,
  LOGO_GAP: 0.04,
  CODE: 0.24,
  EXTRA: 0.28,
  // Of the room for a line, how much its letters take: accents and tails stay
  // inside.
  LINE: 0.85,
  // From the middle of a line down to where its letters stand.
  BASE: 0.28,

  // How wide text is at a size of 1.
  measure( text ) {
    if ( !this.context ) this.context = document.createElement( "canvas" ).getContext( "2d" );
    this.context.font = "1000px " + this.FONT;
    return this.context.measureText( text ).width / 1000;
  },

  // The font has to be there before anything is measured.
  ready() { return document.fonts.load( "20px 'Comic Neue'" ).catch( () => [] ); },

  // The two halves of a list of names, as even as can be, or null for one name.
  halves( text , measure ) {
    const names = text.split( ", " );
    const ways = names.slice( 1 ).map( ( _ , at ) => [ names.slice( 0 , at + 1 ).join( ", " ) + "," , names.slice( at + 1 ).join( ", " ) ] );
    const wide = ( lines ) => Math.max( ...lines.map( measure ) );
    return ways.reduce( ( best , each ) => ( best && wide( best ) <= wide( each ) ? best : each ) , null );
  },

  // Where everything goes: { width , height , lines: [ { text , size , x , y } ] ,
  // logo: { x , y , width , height } | null }. A size is in inches.
  layout( { main , extra = "" , code = "" } , { width , height , logo } , measure ) {
    const margin = Math.min( width , height ) * this.MARGIN;
    const wide = width - 2 * margin , high = height - 2 * margin;
    const lines = [];
    let bottom = height - margin , picture = null;
    // Lines in a box of this height that ends at bottom, all in the largest size
    // that fits.
    const block = ( texts , room ) => {
      const each = room / texts.length;
      const size = Math.min( each * this.LINE , ...texts.map( ( text ) => wide / Math.max( measure( text ) , 0.001 ) ) );
      texts.forEach( ( text , at ) => lines.push( { text: text , size: size , x: width / 2 , y: bottom - room + each * ( at + 0.5 ) + size * this.BASE } ) );
      bottom -= room;
      return size;
    };
    if ( logo ) {
      picture = { x: margin , y: bottom - high * this.LOGO , width: wide , height: high * this.LOGO };
      bottom -= high * ( this.LOGO + this.LOGO_GAP );
    }
    if ( code ) block( [ code ] , high * this.CODE );
    if ( extra ) {
      const room = ( bottom - margin ) * this.EXTRA;
      const two = this.halves( extra , measure );
      const one = wide / measure( extra ) , split = two ? Math.min( room / 2 * this.LINE , ...two.map( ( text ) => wide / measure( text ) ) ) : 0;
      block( split > one ? two : [ extra ] , room );
    }
    if ( main ) block( [ main ] , bottom - margin );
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
