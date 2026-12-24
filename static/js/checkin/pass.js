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
  layout( data ) {
    const whole = /^\d+$/.test( data ) ? "Numeric" : /^[0-9A-Z $%*+\-.\/:]+$/.test( data ) ? "Alphanumeric" : "Byte";
    const [ , front , secret ] = /^([^#a-z]+)#(\.[A-Z2-7]{26})$/.exec( data ) || [];
    const parts = secret ? [ [ front , "Alphanumeric" ] , [ "#" , "Byte" ] , [ secret , "Alphanumeric" ] ] : [ [ data , whole ] ];
    const made = qrcode( 0 , this.level( data ) );
    parts.forEach( ( [ text , mode ] ) => made.addData( text , mode ) );
    made.make();
    return made;
  },

  // Draws data on a canvas of size dots, white margin included.
  canvas( data , size ) {
    const made = this.layout( data ) , count = made.getModuleCount();
    const canvas = Dom.el( "canvas" );
    const dot = Math.max( Math.floor( size / ( count + 8 ) ) , 1 );
    canvas.width = canvas.height = dot * ( count + 8 );
    const context = canvas.getContext( "2d" );
    context.fillStyle = "#ffffff";
    context.fillRect( 0 , 0 , canvas.width , canvas.height );
    context.fillStyle = "#000000";
    for ( let row = 0; row < count; row += 1 ) {
      for ( let column = 0; column < count; column += 1 ) {
        if ( made.isDark( row , column ) ) context.fillRect( ( column + 4 ) * dot , ( row + 4 ) * dot , dot , dot );
      }
    }
    return canvas;
  },

  // Draws data into holder.
  paint( holder , data , size ) {
    // Three times the size it is shown at, for sharp screens.
    const canvas = this.canvas( data , size * 3 );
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
