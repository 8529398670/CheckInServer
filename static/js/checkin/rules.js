// The app's rules: days, one family's record, visits, tags and settings.
// Nothing here reads a clock, the page or the offline copy; what a rule needs is
// passed in. scripts/check_rules.js checks them.
//
// A time is ISO text ("2026-06-27T15:00:00Z"), or "" for none. A day is
// "2026-06-27", in the app's time zone and never the computer's.

const CheckinDays = {
  HOUR: 3600 * 1000,
  DAY: 24 * 3600 * 1000,
  MONTHS: [ "JAN" , "FEB" , "MAR" , "APR" , "MAY" , "JUN" , "JUL" , "AUG" , "SEP" , "OCT" , "NOV" , "DEC" ],
  formats: new Map(),

  // Offered first where a time zone is chosen.
  COMMON_ZONES: [ "America/New_York" , "America/Chicago" , "America/Denver" , "America/Phoenix" , "America/Los_Angeles" , "America/Anchorage" , "Pacific/Honolulu" ],

  // Whether zone is a name like America/New_York. Browsers also take offsets
  // ("+05:00"), which know no daylight saving.
  validZone( zone ) {
    if ( typeof zone !== "string" || !/^[A-Za-z]/.test( zone ) ) return false;
    try { this.format( zone ); } catch ( error ) { return false; }
    return true;
  },

  format( zone ) {
    if ( !this.formats.has( zone ) ) {
      this.formats.set( zone , new Intl.DateTimeFormat( "en-US" , {
        timeZone: zone , hourCycle: "h23" , era: "short" ,
        year: "numeric" , month: "2-digit" , day: "2-digit" , hour: "2-digit" , minute: "2-digit" , second: "2-digit",
      } ) );
    }
    return this.formats.get( zone );
  },

  two( number ) { return String( number ).padStart( 2 , "0" ); },

  // What a clock on the app's wall shows at a time.
  wall( at , zone ) {
    const moment = new Date( at );
    const parts = {};
    this.format( zone ).formatToParts( moment ).forEach( ( part ) => { parts[ part.type ] = part.value; } );
    return {
      year: parts.year.padStart( 4 , "0" ) , month: parts.month , day: parts.day,
      hour: parts.hour , minute: parts.minute , second: parts.second,
      ms: String( moment.getUTCMilliseconds() ).padStart( 3 , "0" ),
    };
  },

  // The zone's offset from UTC at a time, in milliseconds.
  offset( ms , zone ) {
    const wall = this.wall( ms , zone );
    return Date.UTC( wall.year , wall.month - 1 , wall.day , wall.hour , wall.minute , wall.second ) - Math.floor( ms / 1000 ) * 1000;
  },

  // The day a time falls on.
  key( at , zone ) {
    const wall = this.wall( at , zone );
    return wall.year + "-" + wall.month + "-" + wall.day;
  },

  real( year , month , day ) {
    const date = new Date( Date.UTC( year , month - 1 , day ) );
    return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  },

  valid( day ) {
    const found = /^(\d{4})-(\d{2})-(\d{2})$/.exec( day );
    return Boolean( found ) && this.real( Number( found[ 1 ] ) , Number( found[ 2 ] ) , Number( found[ 3 ] ) );
  },

  // Midnight at the start of a day, in milliseconds, or null for no such day.
  start( day , zone ) {
    if ( !this.valid( day ) ) return null;
    const midnight = Date.parse( day + "T00:00:00Z" );
    const guess = this.offset( midnight , zone );
    // The clocks may have changed between the guess and the real time.
    return guess === 0 ? midnight : midnight - this.offset( midnight - guess , zone );
  },

  // 2026-06-27 as the screens show it: 27JUN2026.
  label( day ) {
    if ( !this.valid( day ) ) return day;
    const [ year , month , date ] = day.split( "-" );
    return date + this.MONTHS[ Number( month ) - 1 ] + year;
  },

  // Either form of a day back, or "" when it is neither.
  parse( text ) {
    const day = text.trim();
    if ( this.valid( day ) ) return day;
    const found = /^(\d{2})([A-Za-z]{3})(\d{4})$/.exec( day );
    const month = found ? this.MONTHS.indexOf( found[ 2 ].toUpperCase() ) + 1 : 0;
    if ( !month || !this.real( Number( found[ 3 ] ) , month , Number( found[ 1 ] ) ) ) return "";
    return found[ 3 ] + "-" + this.two( month ) + "-" + found[ 1 ];
  },

  dateText( at , zone ) {
    return at ? this.label( this.key( at , zone ) ) : "";
  },

  timeText( at , zone ) {
    if ( !at ) return "";
    const wall = this.wall( at , zone );
    return wall.hour + ":" + wall.minute + ":" + wall.second + "." + wall.ms;
  },

  // 2026-06-27 11:00, for the spreadsheets.
  minuteText( at , zone ) {
    if ( !at ) return "";
    const wall = this.wall( at , zone );
    return wall.year + "-" + wall.month + "-" + wall.day + " " + wall.hour + ":" + wall.minute;
  },
};

const CheckinText = {
  trim( text ) { return text.replace( /^\p{White_Space}+|\p{White_Space}+$/gu , "" ); },
  words( text ) { return text.split( /\p{White_Space}+/u ).filter( Boolean ); },

  // Letter by letter, so a letter is the same whatever stands beside it.
  lower( text ) {
    return Array.from( text , ( letter ) => ( letter === "\u0130" ? "i" : letter.toLowerCase() ) ).join( "" );
  },

  // Without case and accents, so "José" and "jose" are one word to search.
  fold( text ) {
    return this.lower( text.normalize( "NFD" ).replace( /\p{Mn}/gu , "" ).normalize( "NFC" ) );
  },

  // "JEAN-LUC  o'brien" is "Jean-Luc O'brien": a hyphen starts a new word, an
  // apostrophe or a dot between letters does not. A Chinese character is a
  // word of its own.
  title( text ) {
    const word = /(?:(?!\p{Ideographic})[\p{L}\p{N}\p{M}_])+(?:['’.:·‧․＇．：](?:(?!\p{Ideographic})[\p{L}\p{N}\p{M}_])+)*/gu;
    return this.lower( this.words( text ).join( " " ) ).replace( word , ( found ) => found.replace( /\p{Cased}/u , ( letter ) => {
      const upper = letter.toUpperCase();
      return upper.length > letter.length ? upper[ 0 ] + upper.slice( 1 ).toLowerCase() : upper;
    } ) );
  },

  // How many letters have to change to make one text the other.
  distance( a , b ) {
    const x = Array.from( a ) , y = Array.from( b );
    let before = y.map( ( _ , at ) => at + 1 );
    before.unshift( 0 );
    x.forEach( ( letter , i ) => {
      const now = [ i + 1 ];
      y.forEach( ( other , j ) => now.push( Math.min( before[ j + 1 ] + 1 , now[ j ] + 1 , before[ j ] + ( letter === other ? 0 : 1 ) ) ) );
      before = now;
    } );
    return before[ y.length ];
  },

  order( a , b ) { return a < b ? -1 : a > b ? 1 : 0; },
};

const CheckinRules = {
  // Two check-ins of one family closer together than this are a double click,
  // or two volunteers at once.
  RECENT_MS: 2 * 60 * 1000,
  PARENTS: [ "parent_one" , "parent_two" ],
  // The fields of a parent, an address, a child and a pickup person that hold
  // text.
  PARENT: [ "first_name" , "last_name" , "phone_number" , "email_address" ],
  ADDRESS: [ "street" , "city" , "state" , "zipcode" ],
  CHILD: [ "id" , "first_name" , "last_name" , "birth_date" , "sex" , "notes" ],
  PICKUP: [ "id" , "name" , "phone_number" ],

  fail( code , more ) {
    return Object.assign( new Error( code ) , { code: code } , more );
  },

  // ---- one family's record --------------------------------------------------

  text( value ) {
    if ( value === undefined || value === null ) return "";
    if ( typeof value !== "string" ) throw this.fail( "checkin_invalid" );
    return value;
  },

  whole( value ) {
    if ( value === undefined || value === null ) return 0;
    if ( !Number.isSafeInteger( value ) ) throw this.fail( "checkin_invalid" );
    return value;
  },

  list( value , each ) {
    if ( value === undefined || value === null ) return [];
    if ( !Array.isArray( value ) ) throw this.fail( "checkin_invalid" );
    return value.map( each );
  },

  object( value ) {
    if ( value === undefined || value === null ) return {};
    if ( typeof value !== "object" || Array.isArray( value ) ) throw this.fail( "checkin_invalid" );
    return value;
  },

  // value with each of names there as text, and any other field as it is.
  texts( value , names ) {
    const raw = this.object( value );
    return { ...raw , ...Object.fromEntries( names.map( ( name ) => [ name , this.text( raw[ name ] ) ] ) ) };
  },

  // -1 is an age nobody gave. A birth date says it better, when there is one.
  child( value ) {
    const child = this.texts( value , this.CHILD );
    return { ...child , age: child.age === undefined || child.age === null ? -1 : this.whole( child.age ) };
  },

  // A whole record from what a form or the store holds: every field there, and
  // any other kept as it is.
  family( value ) {
    const raw = this.object( value );
    const record = {
      ...raw,
      parent_one: this.texts( raw.parent_one , this.PARENT ),
      parent_two: this.texts( raw.parent_two , this.PARENT ),
      address: this.texts( raw.address , this.ADDRESS ),
      children: this.list( raw.children , ( each ) => this.child( each ) ),
      pickup: this.list( raw.pickup , ( each ) => this.texts( each , this.PICKUP ) ),
      barcodes: this.list( raw.barcodes , ( code ) => this.text( code ) ),
      created_at: this.text( raw.created_at ),
    };
    return this.dated( record , this.object( raw.barcode_assigned ) );
  },

  // record with its barcodes' dates, or without the field when there are none.
  dated( record , assigned ) {
    const { barcode_assigned: _ , ...rest } = record;
    return Object.keys( assigned ).length ? { ...rest , barcode_assigned: { ...assigned } } : rest;
  },

  full( person ) { return [ person.first_name , person.last_name ].filter( Boolean ).join( " " ); },

  // The parents who have a name.
  parents( record ) { return this.PARENTS.map( ( name ) => record[ name ] ).filter( ( each ) => this.full( each ) !== "" ); },

  // "Maria Lopez", "Maria & Juan Lopez" or "Maria Lopez & Juan Diaz".
  name( record ) {
    const [ one , two ] = this.parents( record );
    if ( !two ) return one ? this.full( one ) : this.names( record.children );
    if ( one.first_name && two.first_name && one.last_name === two.last_name ) return one.first_name + " & " + this.full( two );
    return this.full( one ) + " & " + this.full( two );
  },

  // The children's first names: "Ana, Ben".
  names( children ) { return children.map( ( each ) => each.first_name ).filter( Boolean ).join( ", " ); },

  // How old a child is on a day, or -1.
  age( child , day ) {
    if ( !CheckinDays.valid( child.birth_date ) ) return child.age;
    const [ year , month , date ] = day.split( "-" ).map( Number ) , [ born , in_month , on ] = child.birth_date.split( "-" ).map( Number );
    const years = year - born - ( month < in_month || ( month === in_month && date < on ) ? 1 : 0 );
    return years < 0 ? -1 : years;
  },

  // The words a name search looks at: the parents', the children's and those of
  // anyone who may pick them up.
  searchWords( record ) {
    const names = [ ...this.PARENTS.map( ( name ) => record[ name ] ) , ...record.children ].map( ( each ) => this.full( each ) ).concat( record.pickup.map( ( each ) => each.name ) );
    return Array.from( new Set( names.flatMap( ( name ) => CheckinText.fold( name ).split( /[^\p{L}\p{Nd}]+/u ) ).filter( Boolean ) ) );
  },

  // Names in title case, no stray spaces, each barcode once, and no child or
  // pickup person with nothing filled in.
  normalize( record ) {
    const trimmed = ( value , names ) => ( { ...value , ...Object.fromEntries( names.map( ( name ) => [ name , CheckinText.trim( value[ name ] ) ] ) ) } );
    const titled = ( value , names ) => ( { ...value , ...Object.fromEntries( names.map( ( name ) => [ name , CheckinText.title( value[ name ] ) ] ) ) } );
    const named = ( value , names ) => titled( trimmed( value , names ) , [ "first_name" , "last_name" ] );
    const withId = ( each ) => ( each.id ? each : { ...each , id: this.newId() } );
    return {
      ...record,
      parent_one: named( record.parent_one , this.PARENT ),
      parent_two: named( record.parent_two , this.PARENT ),
      address: trimmed( record.address , this.ADDRESS ),
      children: record.children.map( ( each ) => named( each , this.CHILD ) ).filter( ( each ) => this.full( each ) !== "" ).map( withId ).map( ( each ) => ( {
        ...each,
        birth_date: CheckinDays.valid( each.birth_date ) ? each.birth_date : "",
        age: Math.min( Math.max( each.age , -1 ) , 130 ),
      } ) ),
      pickup: record.pickup.map( ( each ) => titled( trimmed( each , this.PICKUP ) , [ "name" ] ) ).filter( ( each ) => each.name !== "" ).map( withId ),
      barcodes: Array.from( new Set( record.barcodes.map( ( code ) => CheckinText.trim( code ) ).filter( Boolean ) ) ),
    };
  },

  // For a child or a pickup person, so that edits made on two computers are
  // merged person by person.
  newId() {
    return Array.from( crypto.getRandomValues( new Uint8Array( 8 ) ) , ( byte ) => byte.toString( 16 ).padStart( 2 , "0" ) ).join( "" );
  },

  // When each barcode was put on the record. One the record already had keeps
  // its date, or stays without; a new one gets now.
  barcodeDates( barcodes , previous , now ) {
    const had = new Set( previous ? previous.barcodes : [] );
    const dates = ( previous && previous.barcode_assigned ) || {};
    const assigned = {};
    barcodes.forEach( ( code ) => {
      if ( Object.prototype.hasOwnProperty.call( dates , code ) ) assigned[ code ] = dates[ code ];
      else if ( !had.has( code ) ) assigned[ code ] = now;
    } );
    return assigned;
  },

  // A number for a family without a card, so everyone can be scanned: ten
  // digits, the first a 9. Random, because two computers counting give it out
  // twice.
  mintBarcode( taken ) {
    for ( let round = 0; round < 100; round++ ) {
      const [ drawn ] = crypto.getRandomValues( new BigUint64Array( 1 ) );
      const code = "9" + String( drawn % 1000000000n ).padStart( 9 , "0" );
      if ( !taken( code ) ) return code;
    }
    throw this.fail( "checkin_no_barcode" );
  },

  // Every rule of a save. previous is the record before it, or null. about:
  // { now , taken }.
  prepare( record , previous , about ) {
    let ready = this.normalize( this.family( record ) );
    if ( this.name( ready ) === "" ) throw this.fail( "checkin_name_needed" );
    if ( !ready.barcodes.length ) ready = { ...ready , barcodes: [ this.mintBarcode( about.taken ) ] };
    return this.dated( ready , this.barcodeDates( ready.barcodes , previous , about.now ) );
  },

  digits( text ) { return text.replace( /\D/g , "" ); },

  // Whether two texts are the same but for fewer than threshold letters.
  alike( x , y , threshold ) {
    return x !== "" && y !== "" && CheckinText.distance( CheckinText.fold( x ) , CheckinText.fold( y ) ) < threshold;
  },

  personAlike( a , b , threshold ) {
    return this.alike( a.first_name , b.first_name , threshold ) && this.alike( a.last_name , b.last_name , threshold );
  },

  // Whether any parent of one is any parent of the other.
  namesAlike( a , b , threshold ) {
    return this.parents( a ).some( ( one ) => this.parents( b ).some( ( two ) => this.personAlike( one , two , threshold ) ) );
  },

  // One child: the same first name, and nothing else on file that differs.
  sameChild( a , b ) {
    const agrees = ( name ) => a[ name ] === "" || b[ name ] === "" || CheckinText.fold( a[ name ] ) === CheckinText.fold( b[ name ] );
    return a.first_name !== "" && CheckinText.fold( a.first_name ) === CheckinText.fold( b.first_name ) && agrees( "last_name" ) && agrees( "birth_date" );
  },

  // Why two records look like one family.
  compare( a , b , threshold ) {
    const shared = ( of ) => { const has = new Set( of( b ).filter( Boolean ) ); return of( a ).some( ( each ) => has.has( each ) ); };
    return {
      name: this.namesAlike( a , b , threshold ),
      child: a.children.some( ( one ) => one.birth_date !== "" && b.children.some( ( two ) => two.birth_date !== "" && this.sameChild( one , two ) ) ),
      email: shared( ( record ) => this.parents( record ).map( ( each ) => CheckinText.lower( each.email_address ) ) ),
      phone: shared( ( record ) => this.parents( record ).map( ( each ) => this.digits( each.phone_number ) ) ),
      address: this.alike( a.address.street , b.address.street , threshold ) && a.address.zipcode === b.address.zipcode,
      barcode: shared( ( record ) => record.barcodes ),
    };
  },

  // One record from several: kept's own details win, and one it lacks comes
  // from the others. A parent there is no room for may still pick the children
  // up. Every barcode stays, with its earliest date. about is prepare's, with
  // the threshold for names.
  merge( kept , others , about ) {
    const filled = ( value , from ) => ( { ...from , ...Object.fromEntries( Object.entries( value ).filter( ( [ name , each ] ) => !( each === "" || ( name === "age" && each < 0 ) ) || from[ name ] === undefined ) ) } );
    const record = { ...kept , barcodes: kept.barcodes.slice() , children: kept.children.slice() , pickup: kept.pickup.slice() };
    const assigned = { ...kept.barcode_assigned };
    others.forEach( ( other ) => {
      record.barcodes.push( ...other.barcodes );
      Object.entries( other.barcode_assigned || {} ).forEach( ( [ code , at ] ) => {
        if ( !assigned[ code ] || Date.parse( at ) < Date.parse( assigned[ code ] ) ) assigned[ code ] = at;
      } );
      const extra = other.pickup.slice();
      this.parents( other ).forEach( ( parent ) => {
        const same = this.PARENTS.find( ( name ) => this.personAlike( record[ name ] , parent , about.threshold ) );
        const free = this.PARENTS.find( ( name ) => this.full( record[ name ] ) === "" );
        if ( same ) record[ same ] = filled( record[ same ] , parent );
        else if ( free ) record[ free ] = parent;
        else extra.push( { id: this.newId() , name: this.full( parent ) , phone_number: parent.phone_number } );
      } );
      if ( Object.values( record.address ).every( ( each ) => each === "" ) ) record.address = other.address;
      other.children.forEach( ( child ) => {
        const at = record.children.findIndex( ( each ) => each.id === child.id || this.sameChild( each , child ) );
        if ( at < 0 ) record.children.push( child );
        else record.children[ at ] = filled( record.children[ at ] , child );
      } );
      extra.forEach( ( person ) => {
        const at = record.pickup.findIndex( ( each ) => each.id === person.id || CheckinText.fold( each.name ) === CheckinText.fold( person.name ) );
        if ( at < 0 ) record.pickup.push( person );
        else record.pickup[ at ] = filled( record.pickup[ at ] , person );
      } );
      if ( other.created_at && ( !record.created_at || Date.parse( other.created_at ) < Date.parse( record.created_at ) ) ) record.created_at = other.created_at;
      Object.keys( other ).forEach( ( name ) => { if ( record[ name ] === undefined && name !== "barcode_assigned" ) record[ name ] = other[ name ]; } );
    } );
    return this.prepare( record , { barcodes: record.barcodes , barcode_assigned: assigned } , about );
  },

  // ---- visits ---------------------------------------------------------------

  // A visit from the store with every field there. A visit is { id , data }.
  // A child in it has the name as it was, and out_at and out_to once picked up.
  visit( value ) {
    const raw = this.object( value );
    if ( !raw.family_id || isNaN( Date.parse( raw.at ) ) ) throw this.fail( "checkin_invalid" );
    return {
      ...this.texts( raw , [ "family_id" , "name" , "at" , "day" , "station" , "code" ] ),
      children: this.list( raw.children , ( each ) => this.texts( each , [ "id" , "name" , "out_at" , "out_to" ] ) ),
      tags: this.list( raw.tags , ( each ) => this.texts( each , [ "main" , "extra" ] ) ),
    };
  },

  byTime( a , b ) {
    return Date.parse( a.data.at ) - Date.parse( b.data.at ) || CheckinText.order( a.id , b.id );
  },

  // What is printed: a tag for the parents, "Ann and Bob Lee" with the children
  // under it, then one for each child.
  tags( record , children ) {
    return [
      { main: this.name( record ).replace( " & " , " and " ) , extra: children.map( ( each ) => each.first_name ).filter( Boolean ).join( " , " ) },
      ...children.map( ( each ) => ( { main: each.first_name || each.last_name , extra: "" } ) ),
    ];
  },

  // The visit of the children in ids. The tags are kept with it, so a reprint is
  // the same whatever the family is called by then.
  newVisit( { family_id , record , ids , at , zone , station = "" , code = "" } ) {
    const children = record.children.filter( ( each ) => ids.includes( each.id ) );
    if ( !children.length ) throw this.fail( "checkin_no_children" );
    return this.visit( {
      family_id: family_id,
      name: this.name( record ),
      at: at,
      day: CheckinDays.key( at , zone ),
      station: station,
      code: code,
      children: children.map( ( each ) => ( { id: each.id , name: this.full( each ) } ) ),
      tags: this.tags( record , children ),
    } );
  },

  // Pickup codes: no vowels, so they spell nothing, and no letters or digits
  // that look like others.
  CODE: "CDFGHJKMNPQRTVWXY34679",
  CODE_SIZE: 4,

  // One that taken( code ) does not know.
  mintCode( taken ) {
    for ( let round = 0; round < 1000; round++ ) {
      const drawn = crypto.getRandomValues( new Uint32Array( this.CODE_SIZE ) );
      const code = Array.from( drawn , ( number ) => this.CODE[ number % this.CODE.length ] ).join( "" );
      if ( !taken( code ) ) return code;
    }
    throw this.fail( "checkin_no_code" );
  },

  // A code as someone types it.
  codeIn( text ) { return text.toUpperCase().replace( /[^A-Z0-9]/g , "" ); },

  // One row for each day, newest first.
  dayTotals( visits ) {
    const days = new Map();
    visits.forEach( ( { data } ) => {
      if ( !days.has( data.day ) ) days.set( data.day , { families: new Set() , children: new Set() } );
      const row = days.get( data.day );
      row.families.add( data.family_id );
      data.children.forEach( ( each ) => row.children.add( each.id ) );
    } );
    return Array.from( days , ( [ day , row ] ) => ( { day: day , families: row.families.size , children: row.children.size } ) ).sort( ( a , b ) => CheckinText.order( b.day , a.day ) );
  },
};

// What an admin can change. The app's settings are records everyone shares,
// one for each, so two admins changing two of them both keep their change. A
// computer's own (computer: its printer, its name) stay on it.
//
// One nobody changed has no record and reads as its default.
const CheckinSettings = {
  // The longest a picture's address can be.
  PICTURE_MAX: 200000,

  fields: [
    { path: "similarity_threshold" , section: "check_in" , kind: "int" , def: 3 , low: 0 , high: 10 },
    { path: "time_zone" , section: "check_in" , kind: "text" , zones: true , def: "America/New_York" , problem: "checkin_setting_time_zone" , check: ( text ) => CheckinDays.validZone( text ) },
    { path: "ical_url" , section: "check_in" , kind: "text" , def: "" , problem: "checkin_setting_url" , check: ( text ) => text === "" || /^https?:\/\/\S+$/.test( text ) },
    // cards: choices shown side by side with what each one means.
    //
    // "code": the same code on the tags of a visit. "code_checkout": that, and
    // the Here now screen, where the children are checked out by it.
    { path: "pickup.mode" , section: "pickup" , kind: "choice" , cards: true , def: "off" , choices: [ "off" , "code" , "code_checkout" ] },
    // A PNG as a data: address, or "" for tags without one.
    { path: "tag.logo" , section: "tag" , kind: "picture" , def: CheckinLogo , problem: "checkin_setting_picture" , check: ( text ) => text === "" || ( text.length <= CheckinSettings.PICTURE_MAX && /^data:image\/png;base64,[A-Za-z0-9+\/]+=*$/.test( text ) ) },
    // How families' QR codes look (look.js), which a preview shows.
    { path: "qr.center" , section: "qr" , kind: "choice" , cards: true , def: CheckinLook.DEFAULT.center , choices: CheckinLook.CENTERS },
    { path: "qr.picture" , section: "qr" , kind: "picture" , widest: 240 , def: CheckinLook.DEFAULT.picture , problem: "checkin_setting_picture" , check: ( text ) => CheckinLook.validPicture( text ) },
    { path: "qr.dots" , section: "qr" , kind: "choice" , def: CheckinLook.DEFAULT.dots , choices: CheckinLook.DOTS },
    { path: "qr.color" , section: "qr" , kind: "color" , def: CheckinLook.DEFAULT.color , problem: "checkin_setting_color" , check: ( text ) => CheckinLook.validColor( text ) },
    { path: "qr.corners" , section: "qr" , kind: "choice" , def: CheckinLook.DEFAULT.corners , choices: CheckinLook.CORNERS },
    { path: "qr.corner_color" , section: "qr" , kind: "color" , def: CheckinLook.DEFAULT.corner_color , problem: "checkin_setting_color" , check: ( text ) => CheckinLook.validColor( text ) },
    { path: "qr.corner_dots" , section: "qr" , kind: "choice" , def: CheckinLook.DEFAULT.corner_dots , choices: CheckinLook.CORNER_DOTS },
    { path: "site.public_url" , section: "site" , kind: "text" , def: "" , problem: "checkin_setting_site" , check: ( text ) => text === "" || /^https?:\/\/[^\s\/]+$/.test( text ) },
    { path: "printer.printer_name" , section: "computer" , kind: "text" , computer: true , def: "" },
    { path: "printer.speed" , section: "computer" , kind: "int" , computer: true , def: 2 , low: 1 , high: 20 },
    // The label as it comes out of the printer, in inches.
    { path: "printer.page_width" , section: "computer" , kind: "float" , computer: true , def: 2.25 , low: 0.5 , high: 20 },
    { path: "printer.page_height" , section: "computer" , kind: "float" , computer: true , def: 4 , low: 0.5 , high: 20 },
    // How far the text is turned on it, counterclockwise.
    { path: "printer.rotation" , section: "computer" , kind: "choice" , computer: true , def: "90" , choices: [ "0" , "90" , "180" , "270" ] },
    { path: "station.name" , section: "computer" , kind: "text" , computer: true , def: "" },
  ],

  field( path ) {
    return this.fields.find( ( field ) => field.path === path ) || null;
  },

  // A record id takes no dots.
  idOf( path ) { return path.replaceAll( "." , "-" ); },
  ofId( id ) { return this.fields.find( ( field ) => !field.computer && this.idOf( field.path ) === id ) || null; },

  // A value as a form sends it (text) or a record holds it, checked: the
  // value, or an error with code, path, low and high.
  read( path , raw ) {
    const field = this.field( path );
    const fail = ( code ) => CheckinRules.fail( code , { path: path , low: field && field.low , high: field && field.high } );
    if ( !field ) throw fail( "checkin_setting_unknown" );
    const text = typeof raw === "string" ? CheckinText.trim( raw ) : null;
    let value;
    if ( field.kind === "int" || field.kind === "float" ) {
      value = text === null ? raw : /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test( text ) ? Number( text ) : NaN;
      const good = field.kind === "int" ? Number.isInteger( value ) : Number.isFinite( value );
      if ( !good || value < field.low || value > field.high ) throw fail( "checkin_setting_" + field.kind );
    } else if ( field.kind === "choice" ) {
      value = text;
      if ( !field.choices.includes( value ) ) throw fail( "checkin_setting_choice" );
    } else {
      value = text;
      if ( value === null || ( field.check && !field.check( value ) ) ) throw fail( field.problem || "checkin_setting_text" );
    }
    return value;
  },

  // Every setting's value in effect. saved: Map of path -> value; one that no
  // longer passes reads as its default.
  values( saved ) {
    const values = {};
    this.fields.forEach( ( field ) => {
      values[ field.path ] = field.def;
      if ( !saved.has( field.path ) ) return;
      try { values[ field.path ] = this.read( field.path , saved.get( field.path ) ); } catch ( error ) { /* the default */ }
    } );
    return values;
  },
};
