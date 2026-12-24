// A family's phone pass: a link to the public website with their barcode, or
// their own secret, after the "#", which no browser sends to a server. The
// website's pages keep it on the phone and draw the code for the desk's scanner.
// The website (site/) loads this file too.
const CheckinPass = {
  // What a pass's QR code holds: the family's own link, a link with only their
  // barcode, or that barcode alone without a website. The desk's scanner reads
  // each of them. An address in capitals makes a smaller code with a secret.
  code( { site = "" , barcode = "" , secret = "" } ) {
    if ( site && secret ) return site.toUpperCase() + "/#." + secret;
    return site && barcode ? site + "/#" + encodeURIComponent( barcode ) : barcode;
  },

  // The barcode in a scanned pass link, or "".
  barcode( text ) {
    const found = /^https?:\/\/[^\s#]+\/#([A-Za-z0-9-]{1,32})$/i.exec( text );
    return found ? found[ 1 ] : "";
  },

  // The secret in a family's link, or "".
  secret( text ) {
    const [ , secret = "" ] = /^https?:\/\/[^\s#]+\/#\.([A-Z2-7]{26})$/i.exec( text ) || [];
    return secret.toUpperCase();
  },

  // What was typed or scanned where a barcode goes: of a pass link, what it
  // holds.
  typed( text ) {
    return this.barcode( text.trim() ) || text.trim();
  },

  // ---- the QR code ----------------------------------------------------------

  // A long one corrects fewer errors, which keeps its dots large enough to scan.
  level( data ) { return data.length > 64 ? "M" : "Q"; },

  // The code's squares, from vendor/qrcode.js. A secret is in letters a QR code
  // packs tighter, which it only does for a whole text, so the parts are told
  // apart here.
  //
  // Versions 7 to 13 and 21 to 27 have a mark for scanners in the very middle,
  // where a picture would cover it, and zbar then cannot read many of them. With
  // a picture the next version without one is used.
  layout( data , { center } = this.look || CheckinLook.DEFAULT ) {
    const whole = /^\d+$/.test( data ) ? "Numeric" : /^[0-9A-Z $%*+\-.\/:]+$/.test( data ) ? "Alphanumeric" : "Byte";
    const [ , front , secret ] = /^([^#a-z]+)#(\.[A-Z2-7]{26})$/.exec( data ) || [];
    const parts = secret ? [ [ front , "Alphanumeric" ] , [ "#" , "Byte" ] , [ secret , "Alphanumeric" ] ] : [ [ data , whole ] ];
    const drawn = ( version ) => {
      const made = qrcode( version , this.level( data ) );
      parts.forEach( ( [ text , mode ] ) => made.addData( text , mode ) );
      made.make();
      return made;
    };
    const smallest = drawn( 0 ) , version = ( smallest.getModuleCount() - 17 ) / 4;
    const clear = version >= 7 && version <= 13 ? 14 : version >= 21 && version <= 27 ? 28 : version;
    return center === "none" || clear === version ? smallest : drawn( clear );
  },

  // The look of every code here, from CheckinLook.load, and when it is there:
  // await ready before drawing.
  look: null,
  ready: Promise.resolve(),
  using: "",

  // look: from CheckinLook.of or read. Answers when it is ready.
  use( look ) {
    const using = JSON.stringify( look );
    if ( using === this.using ) return this.ready;
    this.using = using;
    this.ready = CheckinLook.load( look ).then( ( loaded ) => { if ( this.using === using ) this.look = loaded; } );
    return this.ready;
  },

  // Draws data on a canvas of at most size dots, white margin included.
  canvas( data , size , look = this.look || CheckinLook.DEFAULT ) {
    const made = this.layout( data , look ) , count = made.getModuleCount();
    const canvas = Dom.el( "canvas" );
    const dot = Math.max( Math.floor( size / ( count + 8 ) ) , 1 );
    canvas.width = canvas.height = dot * ( count + 8 );
    // Drawn without the graphics card, which can answer another canvas's dots
    // when a busy browser reads one back.
    const context = canvas.getContext( "2d" , { willReadFrequently: true } );
    context.fillStyle = "#ffffff";
    context.fillRect( 0 , 0 , canvas.width , canvas.height );
    CheckinLook.draw( context , made , this.level( data ) , look , 4 * dot , dot );
    return canvas;
  },

  // Draws data into holder.
  paint( holder , data , size , look ) {
    // Three times the size it is shown at, for sharp screens.
    const canvas = this.canvas( data , size * 3 , look );
    canvas.className = "checkin-pass";
    canvas.setAttribute( "role" , "img" );
    canvas.setAttribute( "aria-label" , I18n.get( "checkin.pass_label" ) );
    canvas.style.width = canvas.style.height = size + "px";
    holder.replaceChildren( canvas );
  },

  // How long a family's own link stays on the screen: whoever scans it can read
  // their details.
  SHOWN_MS: 60 * 1000,

  // A button that shows and hides the code in holder. of() answers what code
  // takes, or a promise of it.
  toggle( button , holder , of ) {
    button.addEventListener( "click" , async () => {
      if ( !holder.hidden ) return this.hide( button , holder );
      // Another family may be on the screen by the time it is ready.
      const asked = {};
      holder._asked = asked;
      const found = await of();
      await this.ready;
      if ( holder._asked !== asked ) return;
      this.paint( holder , this.code( found ) , 240 );
      holder.prepend( Dom.el( "p" , { class: "small" , text: I18n.get( found.secret && found.site ? "checkin.send_body" : found.site ? "checkin.pass_body" : "checkin.pass_no_site" ) } ) );
      if ( found.secret ) holder._timer = window.setTimeout( () => this.hide( button , holder ) , this.SHOWN_MS );
      Dom.show( holder , true );
      Dom.text( button , I18n.get( "checkin.pass_hide" ) );
    } );
  },

  hide( button , holder ) {
    holder._asked = null;
    window.clearTimeout( holder._timer );
    Dom.clear( holder );
    Dom.show( holder , false );
    Dom.text( button , I18n.get( "checkin.pass_show" ) );
  },
};
