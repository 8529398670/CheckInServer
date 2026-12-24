#!/usr/bin/env node
// Checks the codes between a family's phone and the desk (phone_code.js), with
// invented families. It needs no server.
//
//   node scripts/check_phone_code.js
"use strict";
const fs = require( "fs" );
const path = require( "path" );
const vm = require( "vm" );

// Only this page's own globals, as in a browser.
const page = vm.createContext( { crypto: require( "crypto" ).webcrypto , TextEncoder , TextDecoder , Uint8Array , CompressionStream , DecompressionStream , Blob , btoa , atob , structuredClone } );
const run = ( file , name ) => vm.runInContext( fs.readFileSync( path.join( __dirname , "../static" , file ) , "utf8" ) + "\nglobalThis." + name + " = " + name + ";" , page , { filename: file } );
run( "vendor/qrcode.js" , "qrcode" );
run( "js/checkin/logo.js" , "CheckinLogo" );
run( "js/checkin/look.js" , "CheckinLook" );
run( "js/checkin/rules.js" , "CheckinRules" );
run( "js/checkin/phone_code.js" , "PhoneCode" );
run( "js/checkin/pass.js" , "CheckinPass" );
const { PhoneCode , CheckinPass } = page;

let failed = 0;
function check( name , ok , more ) {
  if ( ok ) return;
  failed += 1;
  console.error( "FAIL " + name + ( more === undefined ? "" : " " + JSON.stringify( more ) ) );
}
const same = ( a , b ) => JSON.stringify( a ) === JSON.stringify( b );
const refused = async ( run ) => { try { await run(); return ""; } catch ( error ) { return error.code || String( error ); } };

const family = ( children , more = {} ) => ( {
  parent_one: { first_name: "Maria" , last_name: "Sample" , phone_number: "937-555-0142" , email_address: "maria.sample@example.com" },
  parent_two: { first_name: "Zoë" , last_name: "Sample" , phone_number: "" , email_address: "" },
  address: { street: "123 Maple St" , city: "Dayton" , state: "OH" , zipcode: "01234-5678" },
  children: Array.from( { length: children } , ( _ , at ) => ( { id: "c" + at , first_name: "Child" + at , last_name: "" , birth_date: at % 2 ? "" : "2022-03-0" + ( at % 9 + 1 ) , age: at % 2 ? at : -1 , sex: at % 2 ? "female" : "" , notes: at ? "" : "Peanuts" } ) ),
  pickup: [ { id: "p0" , name: "Rosa Grande" , phone_number: "+1 (937) 555-0199" } ],
  ...more,
} );
const BARCODE = "9123456789" , SITE = "https://example.org";

( async () => {
  const key = await PhoneCode.makeKey() , other = await PhoneCode.makeKey();
  check( "a key" , PhoneCode.validKey( key.public ) && !PhoneCode.validKey( key.public.slice( 1 ) ) && !PhoneCode.validKey( "" ) );

  // ---- a sign-up ----
  const sheet = PhoneCode.sheet( family( 3 ) );
  check( "a sheet has every field" , same( Object.keys( sheet ).sort() , PhoneCode.paths().sort() ) );
  const code = await PhoneCode.seal( { sheet: sheet , sign_up: "0000000000aa" , edit: "0000000000ab" } , key.public );
  const read = await PhoneCode.open( code , key );
  check( "a sign-up comes back whole" , same( PhoneCode.sheet( PhoneCode.record( read.sheet ) ) , sheet ) && read.barcode === "" && read.sign_up === "0000000000aa" && read.edit === "0000000000ab" , read );
  check( "typed in small letters" , ( await PhoneCode.open( " " + code.toLowerCase() + "\n" , key ) ).sheet.children.length === 3 );
  check( "recognized" , PhoneCode.is( code ) && PhoneCode.started( "ci1" ) && !PhoneCode.is( BARCODE ) );
  check( "nothing readable in it" , !Buffer.from( PhoneCode.fromBase32( code.slice( 4 ) ) ).toString( "latin1" ).includes( "Sample" ) );
  check( "never the same code twice" , code !== await PhoneCode.seal( { sheet: sheet } , key.public ) );
  for ( const children of [ 1 , 3 , 8 ] ) {
    const sent = await PhoneCode.seal( { sheet: PhoneCode.sheet( family( children ) ) , sign_up: "0000000000aa" } , key.public );
    const across = CheckinPass.layout( sent ).getModuleCount();
    check( "a code a scanner can read" , across <= 97 , across );
    console.log( children + " children: " + sent.length + " letters, " + across + " squares across" );
  }

  // ---- changes ----
  const after = { ...sheet , "address.city": "Xenia" , "parent_one.email_address": "" , "parent_one.last_name": "SAMPLE" };
  const changes = PhoneCode.changes( sheet , after );
  check( "only what changed" , same( Object.keys( changes ).sort() , [ "address.city" , "parent_one.email_address" ] ) , changes );
  const change = await PhoneCode.open( await PhoneCode.seal( { sheet: changes , barcode: BARCODE , edit: "00ff10a2b3c4" } , key.public ) , key );
  check( "a change knows whose and which" , change.barcode === BARCODE && change.edit === "00ff10a2b3c4" , change );
  check( "cleared is not unchanged" , change.sheet[ "parent_one.email_address" ] === "" && !( "address.street" in change.sheet ) && !( "children" in change.sheet ) , change );
  const none = await PhoneCode.open( await PhoneCode.seal( { sheet: { children: [] } } , key.public ) , key );
  check( "no children any more" , same( none.sheet , { children: [] } ) , none );
  const kept = PhoneCode.record( { children: [ { ...sheet.children[ 0 ] , notes: "Eggs" } ] } , { ...family( 1 ) , children: [ { ...family( 1 ).children[ 0 ] , later: 1 } ] , later: 2 } );
  check( "what else is on file stays" , kept.children[ 0 ].later === 1 && kept.children[ 0 ].notes === "Eggs" && kept.later === 2 && kept.address.city === "Dayton" , kept );

  // ---- a family's link ----
  const secret = await PhoneCode.linkSecret( key.private , "family-1" , 0 );
  check( "every computer makes the same secret" , PhoneCode.SECRET.test( secret ) && secret === await PhoneCode.linkSecret( key.private , "family-1" , 0 ) );
  const strangers = await Promise.all( [ [ key , "family-2" , 0 ] , [ key , "family-1" , 1 ] , [ other , "family-1" , 0 ] ].map( ( [ of , id , round ] ) => PhoneCode.linkSecret( of.private , id , round ) ) );
  check( "another family, a new code and another key have their own" , new Set( [ secret , ...strangers ] ).size === 4 );
  const keys = await PhoneCode.linkKeys( secret ) , wrong = await PhoneCode.linkKeys( strangers[ 1 ] );
  check( "the server's id is not the secret" , /^[0-9a-f]{32}$/.test( keys.id ) && keys.id !== PhoneCode.hex( PhoneCode.fromBase32( secret ) ) );
  const about = { barcode: BARCODE , edit: "00ff10a2b3c4" };
  const made = await PhoneCode.sealCard( keys , sheet , about ) , twin = await PhoneCode.sealCard( keys , sheet , about );
  const card = await PhoneCode.openCard( keys , made.card );
  check( "a card comes back whole" , same( PhoneCode.sheet( PhoneCode.record( card.sheet ) ) , sheet ) && card.barcode === BARCODE && card.edit === about.edit , card );
  check( "the same card has the same mark" , twin.mark === made.mark && twin.card !== made.card && ( await PhoneCode.sealCard( keys , after , about ) ).mark !== made.mark && ( await PhoneCode.sealCard( wrong , sheet , about ) ).mark !== made.mark );
  const edit = await PhoneCode.sealEdit( keys , { sheet: changes , edit: "00ff10a2b3c5" } );
  const opened = await PhoneCode.openEdit( keys , edit );
  check( "an edit" , same( PhoneCode.sheet( PhoneCode.record( opened.sheet , family( 3 ) ) )[ "address.city" ] , "Xenia" ) && opened.edit === "00ff10a2b3c5" , opened );
  for ( const of of [ wrong , { ...keys , id: wrong.id } ] ) check( "another link opens nothing" , ( await refused( () => PhoneCode.openCard( of , made.card ) ) ) === "checkin_bad_code" && ( await refused( () => PhoneCode.openEdit( of , edit ) ) ) === "checkin_bad_code" );
  check( "a card is no edit" , ( await refused( () => PhoneCode.openEdit( keys , made.card ) ) ) === "checkin_bad_code" );

  // ---- passes ----
  const pass = CheckinPass.code( { site: SITE , barcode: BARCODE , secret: secret } );
  check( "a pass with a link" , pass === "HTTPS://EXAMPLE.ORG/#." + secret && CheckinPass.secret( pass.toLowerCase() ) === secret && CheckinPass.barcode( pass ) === "" , pass );
  const plain = CheckinPass.code( { site: SITE , barcode: "Ab1" } );
  check( "a pass with a barcode" , plain === SITE + "/#Ab1" && CheckinPass.typed( " " + plain + "\n" ) === "Ab1" && CheckinPass.secret( plain ) === "" && CheckinPass.barcode( SITE + "/about" ) === "" , plain );
  check( "a pass without a website" , CheckinPass.code( { barcode: BARCODE , secret: secret } ) === BARCODE );

  // ---- what must be refused ----
  check( "no key here" , ( await refused( () => PhoneCode.open( code , null ) ) ) === "checkin_no_website_key" );
  check( "the key of another check-in" , ( await refused( () => PhoneCode.open( code , other ) ) ) === "checkin_bad_code" );
  for ( const at of [ 6 , 30 , 80 , code.length - 3 ] ) {
    const broken = code.slice( 0 , at ) + ( code[ at ] === "A" ? "B" : "A" ) + code.slice( at + 1 );
    check( "damaged at " + at , ( await refused( () => PhoneCode.open( broken , key ) ) ) === "checkin_bad_code" );
  }
  for ( const text of [ "" , "CI1-" , "CI1-A" , code.slice( 0 , 40 ) , code.slice( 0 , -8 ) , "CI1-" + "A".repeat( 20000 ) ] ) check( "not a code" , ( await refused( () => PhoneCode.open( text , key ) ) ) === "checkin_bad_code" , text.slice( 0 , 20 ) );
  // Anyone can make a code, so a well sealed one can still hold anything.
  const forge = async ( value ) => {
    const { pack } = PhoneCode;
    PhoneCode.pack = () => ( value instanceof Uint8Array ? value : new TextEncoder().encode( JSON.stringify( value ) ) );
    try { return await PhoneCode.seal( {} , key.public ); } finally { PhoneCode.pack = pack; }
  };
  for ( const value of [ new Uint8Array( [ 10 , 200 ] ) , {} , "x" , 7 , null ] ) check( "forged" , ( await refused( async () => PhoneCode.open( await forge( value ) , key ) ) ) === "checkin_bad_code" , value );
  const bomb = await forge( new Uint8Array( 1024 * 1024 ) ).catch( () => "" );
  check( "a huge one" , !bomb || ( await refused( () => PhoneCode.open( bomb , key ) ) ) === "checkin_bad_code" );
  const odd = await PhoneCode.open( await forge( [ {} , "<b>" , 5 , [ "x".repeat( 5000 ) , "A\nB" , 9 ] , [ 1 , [ "../x" , "Al" , null , "x" , 900 , "robot" ] , ...Array( 100 ).fill( [ "" , "Y" ] ) ] , "no" ] ) , key );
  check( "odd values are cut or left out" , odd.barcode === "" && odd.edit === "" && odd.sign_up === "" && odd.sheet[ "parent_one.first_name" ].length === 200 && odd.sheet[ "parent_one.last_name" ] === "A B" && !( "parent_one.phone_number" in odd.sheet ) && !( "pickup" in odd.sheet ) , odd );
  check( "and children too" , odd.sheet.children.length === PhoneCode.MOST_CHILDREN && odd.sheet.children[ 0 ].id === "" && odd.sheet.children[ 0 ].age === 130 && odd.sheet.children[ 0 ].sex === "" , odd.sheet.children[ 0 ] );

  console.log( failed ? failed + " failed" : "ok" );
  process.exit( failed ? 1 : 0 );
} )().catch( ( error ) => { console.error( error ); process.exit( 1 ); } );
