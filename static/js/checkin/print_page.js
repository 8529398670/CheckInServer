// Printing without a print helper: the browser's own print window, with pages
// put together here. Barcodes are drawn here too.
const CheckinPrintPage = {
  // Code 128. Each entry is one symbol: the widths of its bars and the gaps between them, in turn.
  CODE: `
    212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221
    223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321
    112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131
    311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114
    122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141
    214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232
  `.trim().split( /\s+/ ),
  B: 104,
  C: 105,
  STOP: "2331112",

  // The widths of bars and gaps in turn, starting with a bar.
  barcode( number ) {
    const pairs = number.length % 2 === 0 && /^\d+$/.test( number );
    if ( !/^[ -~]+$/.test( number ) ) throw new Error( "printer_invalid" );
    const start = pairs ? this.C : this.B;
    const values = pairs ? number.match( /../g ).map( Number ) : Array.from( number , ( letter ) => letter.charCodeAt( 0 ) - 32 );
    const check = values.reduce( ( sum , value , at ) => sum + value * ( at + 1 ) , start ) % 103;
    return [ start , ...values , check ].map( ( value ) => this.CODE[ value ] ).join( "" ) + this.STOP;
  },

  // The same as a path one unit to a module across and ten down, and how many
  // modules that is.
  bars( number ) {
    let at = 0 , path = "";
    Array.from( this.barcode( number ) , Number ).forEach( ( wide , index ) => {
      if ( index % 2 === 0 ) path += "M" + at + " 0h" + wide + "v10h" + -wide + "z";
      at += wide;
    } );
    return { path: path , across: at };
  },

  // Opens the print window with tags on it. look: { width , height , rotation ,
  // logo }.
  open( tags , look ) {
    return this.show( async ( sheet ) => {
      await CheckinTag.ready();
      sheet.append( ...tags.map( ( tag ) => CheckinTag.page( tag , look ) ) );
      await Promise.all( Array.from( sheet.querySelectorAll( "image" ) , ( image ) => new Promise( ( resolve ) => {
        const shown = new Image();
        shown.onload = shown.onerror = resolve;
        shown.src = image.getAttribute( "href" );
      } ) ) );
    } , look.width + "in " + look.height + "in" , "0" );
  },

  // Opens the print window with what fill puts on the sheet. Done once the
  // window is closed: the browser does not say whether anything was printed.
  // paper and margin: as CSS's @page has them.
  async show( fill , paper , margin ) {
    this.close();
    const sheet = Dom.el( "div" , { class: "checkin-print" , attrs: { "aria-hidden": "true" } } );
    this.sheet = sheet;
    document.body.append( sheet );
    try {
      await fill( sheet );
      // The app locked meanwhile.
      if ( this.sheet !== sheet ) return;
      const size = new CSSStyleSheet();
      size.replaceSync( "@page { size: " + paper + "; margin: " + margin + "; }" );
      this.size = size;
      document.adoptedStyleSheets = [ ...document.adoptedStyleSheets , size ];
      document.body.classList.add( "checkin-printing" );
      await new Promise( ( resolve ) => {
        window.addEventListener( "afterprint" , resolve , { once: true } );
        window.print();
      } );
    } finally {
      if ( this.sheet === sheet ) this.close();
    }
  },

  close() {
    if ( this.sheet ) this.sheet.remove();
    this.sheet = null;
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter( ( each ) => each !== this.size );
    document.body.classList.remove( "checkin-printing" );
  },
};
