// How families' QR codes look: the shapes, the colors and the picture in the
// middle. Admins choose on Check-In Settings (the qr fields of CheckinSettings);
// the public website (site/) gets their choice from the server and loads this
// file too.
//
// The default is the look of MastersClosetTracker's codes. The shapes and the
// room for the picture follow qr-code-styling 1.9.2 (MIT), which drew those.
const CheckinLook = {
  // "none", "cross", "icon" (the app's own) or "picture" (one of theirs).
  CENTERS: [ "cross" , "icon" , "picture" , "none" ],
  DOTS: [ "classy-rounded" , "classy" , "extra-rounded" , "rounded" , "dots" , "square" ],
  CORNERS: [ "extra-rounded" , "square" ],
  // "match": in the shape of the dots.
  CORNER_DOTS: [ "match" , "dot" , "square" ],
  DEFAULT: { center: "cross" , picture: "" , dots: "classy-rounded" , corners: "extra-rounded" , corner_dots: "match" , color: "#913c67" , corner_color: "#913c67" },

  // The longest address of a picture. Every family's phone gets it.
  PICTURE_MAX: 60000,
  validPicture( text ) { return text === "" || ( text.length <= this.PICTURE_MAX && /^data:image\/png;base64,[A-Za-z0-9+\/]+=*$/.test( text ) ); },

  // Scanners need a color that is much darker than the white behind it.
  CONTRAST: 4,
  validColor( text ) {
    if ( !/^#[0-9a-f]{6}$/.test( text ) ) return false;
    const [ red , green , blue ] = [ 1 , 3 , 5 ].map( ( at ) => {
      const value = parseInt( text.slice( at , at + 2 ) , 16 ) / 255;
      return value <= 0.03928 ? value / 12.92 : ( ( value + 0.055 ) / 1.055 ) ** 2.4;
    } );
    return 1.05 / ( 0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05 ) >= this.CONTRAST;
  },

  // A look from anywhere, with the default for whatever is no good.
  read( raw ) {
    const given = raw && typeof raw === "object" ? raw : {};
    const good = {
      center: ( value ) => this.CENTERS.includes( value ),
      picture: ( value ) => this.validPicture( value ),
      dots: ( value ) => this.DOTS.includes( value ),
      corners: ( value ) => this.CORNERS.includes( value ),
      corner_dots: ( value ) => this.CORNER_DOTS.includes( value ),
      color: ( value ) => this.validColor( value ),
      corner_color: ( value ) => this.validColor( value ),
    };
    return Object.fromEntries( Object.entries( this.DEFAULT ).map( ( [ name , def ] ) => [ name , typeof given[ name ] === "string" && good[ name ]( given[ name ] ) ? given[ name ] : def ] ) );
  },

  // From the settings' values. A picture that is not shown is left out.
  of( values ) {
    const look = this.read( Object.fromEntries( Object.keys( this.DEFAULT ).map( ( name ) => [ name , values[ "qr." + name ] ] ) ) );
    return look.center === "picture" ? look : { ...look , picture: "" };
  },

  // ---- the picture in the middle --------------------------------------------

  // The app and the website both serve their icon here.
  ICON: "/icon-192.png",

  // The look with its picture ready to draw as image, or null: a code without
  // one still scans.
  async load( look ) {
    const source = { cross: this.CROSS , icon: this.ICON , picture: look.picture }[ look.center ];
    if ( !source ) return { ...look , image: null };
    const image = new Image();
    image.src = source;
    try { await image.decode(); } catch ( error ) { return { ...look , image: null }; }
    return { ...look , image: image };
  },

  // How much of the code the picture may cover, as a share of what each level
  // of error correction can lose.
  SHARE: 0.4,
  LOSS: { L: 0.07 , M: 0.15 , Q: 0.25 , H: 0.3 },
  // The white around the picture, in squares.
  MARGIN: 0.35,

  // The squares left out for a picture, across and down: odd, to be in the exact
  // middle. aspect: its height for its width.
  hole( count , aspect , level ) {
    const most = Math.floor( this.SHARE * this.LOSS[ level ] * count * count ) , side = count - 14;
    if ( most <= 0 || !( aspect > 0 ) ) return [ 0 , 0 ];
    const odd = ( number ) => 1 + 2 * Math.ceil( ( number - 1 ) / 2 );
    let across = Math.min( Math.max( Math.floor( Math.sqrt( most / aspect ) ) , 1 ) , side );
    if ( across % 2 === 0 ) across -= 1;
    let down = odd( across * aspect );
    if ( across * down > most || down > side ) {
      down = Math.max( Math.min( down - 2 , side % 2 ? side : side - 1 ) , 1 );
      across = odd( down / aspect );
      while ( across > 1 && ( across * down > most || across > side ) ) across -= 2;
    }
    return across * down <= most ? [ across , down ] : [ 0 , 0 ];
  },

  // ---- drawing --------------------------------------------------------------

  // How round a dot's corners are: [ top left , top right , bottom right ,
  // bottom left ], in squares, from which of its neighbors are dark.
  round( shape , { left , right , top , bottom } ) {
    if ( shape === "square" ) return [ 0 , 0 , 0 , 0 ];
    if ( shape === "dots" ) return [ 0.5 , 0.5 , 0.5 , 0.5 ];
    const free = [ !left && !top , !right && !top , !right && !bottom , !left && !bottom ];
    if ( shape.startsWith( "classy" ) ) free[ 1 ] = free[ 3 ] = false;
    const alone = free.filter( Boolean ).length === 1;
    return free.map( ( each ) => ( each ? ( alone && shape.endsWith( "-rounded" ) ? 1 : 0.5 ) : 0 ) );
  },

  // Adds a square of size to the path, with corners as round answers them.
  box( context , x , y , size , [ a , b , c , d ] ) {
    context.moveTo( x + a , y );
    context.arcTo( x + size , y , x + size , y + size , b );
    context.arcTo( x + size , y + size , x , y + size , c );
    context.arcTo( x , y + size , x , y , d );
    context.arcTo( x , y , x + size , y , a );
    context.closePath();
  },

  // Draws code (vendor/qrcode.js) with its top left corner at start, each of its
  // squares dot wide. level: its error correction. look: from load.
  draw( context , code , level , look , start , dot ) {
    const count = code.getModuleCount();
    const { image } = look;
    const aspect = image ? image.naturalHeight / image.naturalWidth : 0;
    const [ across , down ] = image ? this.hole( count , aspect , level ) : [ 0 , 0 ];
    const corner = ( row , column ) => ( row < 7 && ( column < 7 || column >= count - 7 ) ) || ( row >= count - 7 && column < 7 );
    const covered = ( row , column ) => Math.abs( 2 * row + 1 - count ) < down && Math.abs( 2 * column + 1 - count ) < across;
    const dark = ( row , column ) => row >= 0 && column >= 0 && row < count && column < count && code.isDark( row , column ) && !corner( row , column ) && !covered( row , column );
    const dots = ( size , is , left , top ) => {
      for ( let row = 0; row < size; row += 1 ) {
        for ( let column = 0; column < size; column += 1 ) {
          if ( !is( row , column ) ) continue;
          const near = { left: is( row , column - 1 ) , right: is( row , column + 1 ) , top: is( row - 1 , column ) , bottom: is( row + 1 , column ) };
          this.box( context , left + column , top + row , 1 , this.round( look.dots , near ) );
        }
      }
    };
    const all = ( radius ) => [ radius , radius , radius , radius ];

    context.save();
    context.translate( start , start );
    context.scale( dot , dot );
    context.fillStyle = look.color;
    context.beginPath();
    dots( count , dark , 0 , 0 );
    context.fill();

    context.fillStyle = look.corner_color;
    const radius = look.corners === "square" ? 0 : 2.5;
    [ [ 0 , 0 ] , [ count - 7 , 0 ] , [ 0 , count - 7 ] ].forEach( ( [ left , top ] ) => {
      context.beginPath();
      this.box( context , left , top , 7 , all( radius ) );
      this.box( context , left + 1 , top + 1 , 5 , all( Math.max( radius - 1 , 0 ) ) );
      context.fill( "evenodd" );
      context.beginPath();
      const middle = look.corner_dots === "match" && look.dots === "dots" ? "dot" : look.corner_dots;
      // Nine separate dots are no corner to a scanner, so those get a circle.
      if ( middle === "match" ) dots( 3 , ( row , column ) => row >= 0 && column >= 0 && row < 3 && column < 3 , left + 2 , top + 2 );
      else this.box( context , left + 2 , top + 2 , 3 , all( middle === "dot" ? 1.5 : 0 ) );
      context.fill();
    } );

    if ( across ) {
      const scale = Math.min( ( across - 2 * this.MARGIN ) , ( down - 2 * this.MARGIN ) / aspect );
      context.imageSmoothingQuality = "high";
      context.drawImage( image , ( count - scale ) / 2 , ( count - scale * aspect ) / 2 , scale , scale * aspect );
    }
    context.restore();
  },

  // The cross: a PNG of 107 by 98, black on nothing.
  CROSS: "data:image/png;base64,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",
};
