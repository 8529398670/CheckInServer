// The codes that carry a family's details between their phone and the desk.
// The public website (site/) and the app both load this file.
//
// Phone to desk: "CI1-" + base32. A sign-up that only an unlocked app can
// open. The website never sees it: the phone shows it as a QR code and the
// desk's scanner types it.
//
// A family's link: what is after "#." in https://example.org/#.<secret>. The
// secret is worked out from the website key's private half, so only an unlocked
// checkin can, and every computer gets the same one. From it come a lookup id,
// which the server knows, and a key, which it does not. Under that id the server
// keeps the card, which is the family's details, and the edit, which is what
// they changed and nobody at the desk has answered yet. The link is only shown
// on a screen, for the family's own phone, and never printed.
//
// Inside, all are the same: JSON, deflated when that is smaller, then encrypted.
// Base32 in capitals because a QR code packs that tightly, and because a scanner
// types it right whatever Caps Lock says.
//
// Details travel as a sheet: { field path: value }, with only the fields that
// are meant. One that is absent is unchanged; "" was cleared.
const PhoneCode = {
  PREFIX: "CI1-",
  shape: /^CI1-([A-Z2-7]+)$/,
  letters: "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567",
  // A code is untrusted, and a small one can decompress into a huge text.
  MOST: 64 * 1024,
  MOST_TEXT: 200,
  MOST_CHILDREN: 20,
  MOST_PICKUP: 10,

  // The place of each in a code: new ones go at the end.
  TEXTS: [
    "parent_one.first_name" , "parent_one.last_name" , "parent_one.phone_number" , "parent_one.email_address",
    "parent_two.first_name" , "parent_two.last_name" , "parent_two.phone_number" , "parent_two.email_address",
    "address.street" , "address.city" , "address.state" , "address.zipcode",
  ],
  CHILD: [ "id" , "first_name" , "last_name" , "birth_date" , "age" , "sex" , "notes" ],
  PERSON: [ "id" , "name" , "phone_number" ],

  fail( code ) { return Object.assign( new Error( code ) , { code: code } ); },

  clean( text ) { return text.replace( /\s+/g , "" ).toUpperCase(); },
  is( text ) { return this.shape.test( this.clean( text ) ); },
  // Perhaps the start of one, still being typed.
  started( text ) { return /^CI1/i.test( text ); },

  // ---- sheets ---------------------------------------------------------------

  paths() { return [ ...this.TEXTS.slice( 0 , 8 ) , "children" , "pickup" , ...this.TEXTS.slice( 8 ) ]; },

  text( value ) { return typeof value === "string" ? value.replace( /\p{Cc}+/gu , " " ).trim().slice( 0 , this.MOST_TEXT ) : ""; },

  // Whatever value is, as a child or a pickup person with these fields.
  item( value , names ) {
    const item = Object.fromEntries( names.map( ( name ) => [ name , this.text( value[ name ] ) ] ) );
    if ( !/^[A-Za-z0-9_-]{1,64}$/.test( item.id ) ) item.id = "";
    if ( "age" in item ) item.age = Number.isInteger( value.age ) && value.age >= 0 ? Math.min( value.age , 130 ) : -1;
    if ( "sex" in item && ![ "male" , "female" ].includes( item.sex ) ) item.sex = "";
    return item;
  },

  children( list ) { return ( list || [] ).slice( 0 , this.MOST_CHILDREN ).map( ( each ) => this.item( each , this.CHILD ) ); },
  pickup( list ) { return ( list || [] ).slice( 0 , this.MOST_PICKUP ).map( ( each ) => this.item( each , this.PERSON ) ); },

  // A family's record as a sheet with every field.
  sheet( record ) {
    const sheet = {};
    this.TEXTS.forEach( ( path ) => {
      const [ part , name ] = path.split( "." );
      sheet[ path ] = this.text( ( record[ part ] || {} )[ name ] );
    } );
    sheet.children = this.children( record.children );
    sheet.pickup = this.pickup( record.pickup );
    return sheet;
  },

  // A record from a sheet, over another one when given. What else is on file
  // about a child or a pickup person stays with them.
  record( sheet , over = {} ) {
    const record = structuredClone( over );
    Object.entries( sheet ).forEach( ( [ path , value ] ) => {
      if ( Array.isArray( value ) ) {
        const old = record[ path ] || [];
        record[ path ] = value.map( ( each ) => ( { ...old.find( ( other ) => other.id && other.id === each.id ) , ...each } ) );
        return;
      }
      const [ part , name ] = path.split( "." );
      record[ part ] = { ...record[ part ] , [ name ]: value };
    } );
    return record;
  },

  // The desk writes names its own way ("SAMPLE" becomes "Sample"), which is no
  // change.
  same( a , b ) { return JSON.stringify( a ).toLowerCase() === JSON.stringify( b ).toLowerCase(); },

  // The fields of after that differ from before.
  changes( before , after ) {
    return Object.fromEntries( Object.entries( after ).filter( ( [ path , value ] ) => before[ path ] === undefined || !this.same( before[ path ] , value ) ) );
  },

  // What a sheet says, without its empty fields.
  filled( sheet ) {
    return Object.fromEntries( Object.entries( sheet ).filter( ( [ , value ] ) => value.length ) );
  },

  // ---- packing --------------------------------------------------------------

  // details: { sheet , barcode , edit , sign_up }. edit is this change's own id,
  // in hex, and sign_up that of a family that signed up on a phone, the same
  // however often they change their answers.
  //
  // The names are left out: a list has its values in the order above, and null
  // for a field that is absent.
  pack( { sheet , barcode = "" , edit = "" , sign_up = "" } ) {
    const rows = ( list , names ) => ( list ? list.map( ( each ) => names.map( ( name ) => each[ name ] ) ) : null );
    const packed = [ barcode , edit , sign_up , this.TEXTS.map( ( path ) => ( path in sheet ? sheet[ path ] : null ) ) , rows( sheet.children , this.CHILD ) , rows( sheet.pickup , this.PERSON ) ];
    return new TextEncoder().encode( JSON.stringify( packed ) );
  },

  hex( bytes ) { return Array.from( bytes , ( byte ) => byte.toString( 16 ).padStart( 2 , "0" ) ).join( "" ); },
  unhex( text ) { return ( text.match( /../g ) || [] ).map( ( pair ) => parseInt( pair , 16 ) ); },
  newId() { return this.hex( crypto.getRandomValues( new Uint8Array( 6 ) ) ); },

  // Back again. Whatever is not as pack makes it is left out.
  unpack( bytes ) {
    let packed;
    try { packed = JSON.parse( new TextDecoder( "utf-8" , { fatal: true } ).decode( bytes ) ); } catch ( error ) { throw this.fail( "checkin_bad_code" ); }
    if ( !Array.isArray( packed ) ) throw this.fail( "checkin_bad_code" );
    const [ barcode , edit , sign_up , texts , children , pickup ] = packed;
    const hex = ( value ) => ( typeof value === "string" && /^[0-9a-f]{0,32}$/.test( value ) ? value : "" );
    const named = ( rows , names ) => rows.filter( Array.isArray ).map( ( row ) => Object.fromEntries( names.map( ( name , at ) => [ name , row[ at ] ] ) ) );
    const sheet = {};
    if ( Array.isArray( texts ) ) this.TEXTS.forEach( ( path , at ) => { if ( typeof texts[ at ] === "string" ) sheet[ path ] = this.text( texts[ at ] ); } );
    if ( Array.isArray( children ) ) sheet.children = this.children( named( children , this.CHILD ) );
    if ( Array.isArray( pickup ) ) sheet.pickup = this.pickup( named( pickup , this.PERSON ) );
    return { sheet: sheet , barcode: this.text( barcode ) , edit: hex( edit ) , sign_up: hex( sign_up ) };
  },

  // ---- compressing, and base32 ----------------------------------------------

  // stream: a CompressionStream or a DecompressionStream.
  async through( stream , bytes ) {
    const reader = new Blob( [ bytes ] ).stream().pipeThrough( stream ).getReader();
    const parts = [];
    let size = 0;
    for ( ;; ) {
      const { done , value } = await reader.read();
      if ( done ) break;
      size += value.length;
      if ( size > this.MOST ) {
        reader.cancel().catch( () => {} );
        throw this.fail( "checkin_bad_code" );
      }
      parts.push( value );
    }
    return new Uint8Array( await new Blob( parts ).arrayBuffer() );
  },

  inflate( bytes ) { return this.through( new DecompressionStream( "deflate-raw" ) , bytes ); },

  // The first byte says which it was. An old phone cannot compress.
  async squeeze( bytes ) {
    let small = bytes;
    try { small = await this.through( new CompressionStream( "deflate-raw" ) , bytes ); } catch ( error ) { /* as it is */ }
    const squeezed = small.length < bytes.length;
    return new Uint8Array( [ squeezed ? 1 : 0 , ...( squeezed ? small : bytes ) ] );
  },

  async unsqueeze( bytes ) {
    if ( bytes[ 0 ] > 1 || !bytes.length ) throw this.fail( "checkin_bad_code" );
    return bytes[ 0 ] ? this.inflate( bytes.slice( 1 ) ) : bytes.slice( 1 );
  },

  toBase32( bytes ) {
    let text = "" , value = 0 , bits = 0;
    bytes.forEach( ( byte ) => {
      value = ( ( value << 8 ) | byte ) & 0xFFFF;
      for ( bits += 8; bits >= 5; bits -= 5 ) text += this.letters[ ( value >>> ( bits - 5 ) ) & 31 ];
    } );
    return bits ? text + this.letters[ ( value << ( 5 - bits ) ) & 31 ] : text;
  },

  fromBase32( text ) {
    const out = [];
    let bits = 0 , value = 0;
    for ( const letter of text ) {
      value = ( ( value << 5 ) | this.letters.indexOf( letter ) ) & 0xFFF;
      bits += 5;
      if ( bits >= 8 ) {
        out.push( ( value >>> ( bits - 8 ) ) & 255 );
        bits -= 8;
      }
    }
    return new Uint8Array( out );
  },

  toBase64( bytes ) { return btoa( String.fromCharCode( ...bytes ) ).replaceAll( "+" , "-" ).replaceAll( "/" , "_" ).replace( /=+$/ , "" ); },
  fromBase64( text ) { return Uint8Array.from( atob( text.replaceAll( "-" , "+" ).replaceAll( "_" , "/" ) ) , ( letter ) => letter.charCodeAt( 0 ) ); },

  // ---- the website key ------------------------------------------------------

  CURVE: { name: "ECDH" , namedCurve: "P-256" },

  // A new pair: { public , private }, for the checks in scripts/. The
  // checkin's own comes from `config website-key` on the server, which writes
  // the public half to config.yaml and prints the private half once. The
  // website's pages have the public half, which anyone may know. It seals what
  // only the private half opens, and the app keeps that with its records.
  async makeKey() {
    const pair = await crypto.subtle.generateKey( this.CURVE , true , [ "deriveBits" ] );
    return {
      public: this.toBase64( new Uint8Array( await crypto.subtle.exportKey( "raw" , pair.publicKey ) ) ),
      private: ( await crypto.subtle.exportKey( "jwk" , pair.privateKey ) ).d,
    };
  },

  validKey( text ) {
    if ( !/^[A-Za-z0-9_-]{87}$/.test( text ) ) return false;
    return this.fromBase64( text )[ 0 ] === 4;
  },

  async derive( secret , salt , purpose , bytes ) {
    const from = await crypto.subtle.importKey( "raw" , secret , "HKDF" , false , [ "deriveBits" ] );
    return new Uint8Array( await crypto.subtle.deriveBits( { name: "HKDF" , hash: "SHA-256" , salt: salt , info: new TextEncoder().encode( purpose ) } , from , bytes * 8 ) );
  },

  async cipher( key , iv , tag , more ) {
    const sealing = await crypto.subtle.importKey( "raw" , key , "AES-GCM" , false , [ "encrypt" , "decrypt" ] );
    const how = { name: "AES-GCM" , iv: iv , tagLength: tag * 8 , additionalData: more };
    return {
      seal: async ( bytes ) => new Uint8Array( await crypto.subtle.encrypt( how , sealing , bytes ) ),
      open: async ( bytes ) => new Uint8Array( await crypto.subtle.decrypt( how , sealing , bytes ) ),
    };
  },

  // ---- for the app only ---------------------------------------------------

  // Sealed with a key made for this one code, whose public half goes in front
  // of it: only its first coordinate, because both points that have it give the
  // same secret. purpose: so that one kind of code never passes for another.
  // more: what it belongs to, which is not in it.
  async exchange( mine , theirs , sent , site , purpose , more ) {
    const secret = new Uint8Array( await crypto.subtle.deriveBits( { name: "ECDH" , public: theirs } , mine , 256 ) );
    const made = await this.derive( secret , new Uint8Array( [ ...sent , ...site ] ) , purpose , 28 );
    return this.cipher( made.slice( 0 , 16 ) , made.slice( 16 ) , 16 , new TextEncoder().encode( more ) );
  },

  async wrap( details , public_key , purpose , more = "" ) {
    const site = this.fromBase64( public_key );
    const theirs = await crypto.subtle.importKey( "raw" , site , this.CURVE , false , [] );
    const mine = await crypto.subtle.generateKey( this.CURVE , false , [ "deriveBits" ] );
    const sent = new Uint8Array( await crypto.subtle.exportKey( "raw" , mine.publicKey ) ).slice( 1 , 33 );
    const { seal } = await this.exchange( mine.privateKey , theirs , sent , site , purpose , more );
    return [ ...sent , ...await seal( await this.squeeze( this.pack( details ) ) ) ];
  },

  // key: the pair of makeKey.
  async unwrap( bytes , key , purpose , more = "" ) {
    if ( !key ) throw this.fail( "checkin_no_website_key" );
    try {
      const site = this.fromBase64( key.public ) , sent = bytes.slice( 0 , 32 );
      const halves = ( of ) => ( { x: this.toBase64( of.slice( 1 , 33 ) ) , y: this.toBase64( of.slice( 33 ) ) } );
      const mine = await crypto.subtle.importKey( "jwk" , { kty: "EC" , crv: "P-256" , ...halves( site ) , d: key.private } , this.CURVE , false , [ "deriveBits" ] );
      const theirs = await crypto.subtle.importKey( "raw" , this.point( sent ) , this.CURVE , false , [] );
      const { open } = await this.exchange( mine , theirs , sent , site , purpose , more );
      return this.unpack( await this.unsqueeze( await open( bytes.slice( 32 ) ) ) );
    } catch ( error ) {
      throw this.fail( "checkin_bad_code" );
    }
  },

  // ---- phone to desk --------------------------------------------------------

  async seal( details , public_key ) {
    return this.PREFIX + this.toBase32( new Uint8Array( await this.wrap( details , public_key , "check-in-server phone to desk" ) ) );
  },

  // What a code holds: { sheet , edit , sign_up }.
  async open( text , key ) {
    const found = this.shape.exec( this.clean( text ) );
    if ( !found ) throw this.fail( "checkin_bad_code" );
    return this.unwrap( this.fromBase32( found[ 1 ] ) , key , "check-in-server phone to desk" );
  },

  // ---- a family's link -------------------------------------------------------

  SECRET: /^[A-Z2-7]{26}$/,

  // A family's own secret. private_half: the website key's. round: goes up when
  // they get a new QR code, which ends the links before it.
  async linkSecret( private_half , id , round ) {
    return this.toBase32( await this.derive( this.fromBase64( private_half ) , new TextEncoder().encode( id + "\n" + round ) , "check-in-server family link" , 16 ) );
  },

  // { id , key }: id is where the server keeps the card and the edit.
  async linkKeys( secret ) {
    const from = this.fromBase32( secret );
    return {
      id: this.hex( await this.derive( from , new Uint8Array() , "check-in-server link id" , 16 ) ),
      key: await this.derive( from , new Uint8Array() , "check-in-server link key" , 16 ),
    };
  },

  async linkSeal( { id , key } , packed , purpose ) {
    const iv = crypto.getRandomValues( new Uint8Array( 12 ) );
    const { seal } = await this.cipher( key , iv , 16 , new TextEncoder().encode( purpose + "\n" + id ) );
    return this.toBase64( new Uint8Array( [ ...iv , ...await seal( await this.squeeze( packed ) ) ] ) );
  },

  async linkOpen( { id , key } , text , purpose ) {
    try {
      const bytes = this.fromBase64( text );
      const { open } = await this.cipher( key , bytes.slice( 0 , 12 ) , 16 , new TextEncoder().encode( purpose + "\n" + id ) );
      return this.unpack( await this.unsqueeze( await open( bytes.slice( 12 ) ) ) );
    } catch ( error ) {
      throw this.fail( "checkin_bad_code" );
    }
  },

  // The family's details as their phone gets them: { card , mark }. The mark is
  // the same for the same card, so a computer knows what is there already, and
  // says nothing to anyone without the key. edit: the change from a phone that
  // the desk answered last, so the phone knows that it is done.
  async sealCard( keys , sheet , { barcode = "" , edit = "" } = {} ) {
    const packed = this.pack( { sheet: sheet , barcode: barcode , edit: edit } );
    const sum = new Uint8Array( await crypto.subtle.digest( "SHA-256" , packed ) );
    return { card: await this.linkSeal( keys , packed , "card" ) , mark: this.hex( await this.derive( keys.key , sum , "check-in-server card mark" , 12 ) ) };
  },

  // { sheet , barcode , edit }.
  openCard( keys , text ) { return this.linkOpen( keys , text , "card" ); },

  // What the family changed: { sheet , edit }. edit names this change.
  sealEdit( keys , { sheet , edit } ) { return this.linkSeal( keys , this.pack( { sheet: sheet , edit: edit } ) , "edit" ); },
  openEdit( keys , text ) { return this.linkOpen( keys , text , "edit" ); },

  // A point of the curve from its first coordinate: y² = x³ - 3x + b. A number
  // that is on no point is refused by the browser.
  point( sent ) {
    const p = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
    const b = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
    const x = Array.from( sent ).reduce( ( sum , byte ) => sum * 256n + BigInt( byte ) , 0n );
    let y = 1n , base = ( ( ( x * x * x - 3n * x + b ) % p ) + p ) % p;
    for ( let power = ( p + 1n ) / 4n; power; power >>= 1n ) {
      if ( power & 1n ) y = ( y * base ) % p;
      base = ( base * base ) % p;
    }
    return new Uint8Array( [ 4 , ...sent , ...this.unhex( y.toString( 16 ).padStart( 64 , "0" ) ) ] );
  },
};
