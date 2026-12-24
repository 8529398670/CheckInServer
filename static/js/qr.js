// QR codes: for the authenticator app, and for getting a login or invite link
// onto a phone without typing it.
const Qr = {
  // For the authenticator app. Black on white whatever the theme: scanners want
  // the contrast, and four modules of margin.
  draw( canvas , text ) {
    const code = qrcode( 0 , "M" );
    code.addData( text );
    code.make();
    const quiet = 4;
    const scale = 5;
    const count = code.getModuleCount();
    canvas.width = canvas.height = ( count + quiet * 2 ) * scale;
    const context = canvas.getContext( "2d" );
    context.fillStyle = "#ffffff";
    context.fillRect( 0 , 0 , canvas.width , canvas.height );
    context.fillStyle = "#000000";
    for ( let row = 0; row < count; row++ ) {
      for ( let column = 0; column < count; column++ ) {
        if ( code.isDark( row , column ) ) {
          context.fillRect( ( column + quiet ) * scale , ( row + quiet ) * scale , scale , scale );
        }
      }
    }
  },

  // The look of families' codes (checkin/look.js) as this browser last knew it: the
  // settings that hold it are sealed while the app is locked. It is no secret.
  LOOK: "checkin-look",
  keep( look ) {
    try { window.localStorage.setItem( this.LOOK , JSON.stringify( look ) ); } catch ( error ) { /* the default next time */ }
  },
  ready() {
    if ( CheckinPass.using ) return CheckinPass.ready;
    let kept = null;
    try { kept = JSON.parse( window.localStorage.getItem( this.LOOK ) ); } catch ( error ) { /* the default */ }
    return CheckinPass.use( CheckinLook.read( kept ) );
  },

  // A link, in that look. Drawn three times as large as it is shown, for sharp
  // screens.
  styled( canvas , text ) {
    const across = CheckinPass.layout( text ).getModuleCount() + 8;
    const drawn = CheckinPass.canvas( text , across * 15 );
    canvas.width = canvas.height = drawn.width;
    canvas.style.width = across * 5 + "px";
    canvas.getContext( "2d" ).drawImage( drawn , 0 , 0 );
  },

  // A button that shows and hides the code for the link in value. A link is
  // spent once used, so whoever shows a new one calls hide, or the code on
  // screen would still be the old link's.
  toggle( button , canvas , value ) {
    button.addEventListener( "click" , async () => {
      if ( !canvas.hidden ) return this.hide( canvas );
      await this.ready();
      this.styled( canvas , value.textContent );
      Dom.show( canvas , true );
    } );
  },

  hide( canvas ) {
    Dom.show( canvas , false );
  },
};
