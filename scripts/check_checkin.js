#!/usr/bin/env node
// Runs the app's browser scripts against a running app, as several computers
// would, and checks what the desk does with them (desk.js), replacing the
// encryption key, and the PIN lockout. The app must be new, with no key yet: this
// makes one, and saves invented families. The rules themselves are checked by
// check_rules.js.
//
//   node scripts/check_checkin.js <app url> <website url> <login link of the owner> <login link of a user> [file]
//
// The app has website.enabled on, and the website (site/) is started with
// -checkin and the app's website.sock.
//
// file, when given, gets the encryption key in use at the end.
const fs = require( "fs" );
const { load } = require( "./checkin_page.js" );

let failed = 0;
function check( name , ok , more ) {
  if ( ok ) return;
  failed += 1;
  console.error( "FAIL " + name + ( more === undefined ? "" : " " + JSON.stringify( more ) ) );
}
const refused = async ( promise ) => { try { await promise; return ""; } catch ( error ) { return error.code || error.message; } };

// VaultStore's, in memory.
class Kept {
  constructor() { this.rows = new Map(); }
  async update( name , change ) {
    const before = this.rows.has( name ) ? this.rows.get( name ) : null;
    const after = change( before );
    if ( after === null ) this.rows.delete( name );
    else if ( after !== undefined ) this.rows.set( name , after );
    return after === undefined ? before : after;
  }
  get( name ) { return this.update( name , () => undefined ); }
}

const person = ( first_name , last_name , more = {} ) => ( { first_name: first_name , last_name: last_name , ...more } );

// What the screens call, on two computers: ann a user's, bob an admin's.
async function desks( ann , bob ) {
  const meet = async () => { for ( const at of [ ann , bob , ann ] ) { await at.sync(); await at.desk.refresh(); } };
  await meet();
  const before = bob.desk.settings().values;
  await bob.desk.saveSettings( { similarity_threshold: "3" , "pickup.mode": "code" , "station.name": "Front desk" } );
  check( "one bad setting saves none" , ( await refused( bob.desk.saveSettings( { "pickup.mode": "off" , similarity_threshold: "lots" } ) ) ) === "checkin_setting_int" && bob.desk.pickup === "code" );
  await meet();
  check( "settings reach everyone" , ann.desk.pickup === "code" );
  check( "a computer's own stay there" , ann.desk.settings().values[ "station.name" ] === "" && bob.desk.settings().values[ "station.name" ] === "Front desk" );

  // Registered, found and checked in, all without a network.
  ann.net.down = true;
  const form = { parent_one: person( "  marisol " , "TESTÍNEZ" , { phone_number: "555-0177" } ) , children: [ person( "ana" , "" , { birth_date: "2022-03-04" } ) , person( "ben" , "" ) ] };
  const made = await ann.desk.register( form );
  const [ ana , ben ] = made.record.children;
  check( "registered by the rules" , made.name === "Marisol Testínez" && ana.first_name === "Ana" && /^9\d{9}$/.test( made.record.barcodes[ 0 ] ) , made );
  check( "found by a parent and by a child" , [ "testinez mari" , "ben" ].every( ( text ) => ann.desk.search( text )[ 0 ].id === made.id ) && ann.desk.index.byBarcode( made.record.barcodes[ 0 ] )[ 0 ].id === made.id );
  const [ came , twice ] = await Promise.allSettled( [ ann.desk.checkIn( made.id , { children: [ ana.id , ben.id ] } ) , ann.desk.checkIn( made.id , { children: [ ana.id , ben.id ] } ) ] );
  check( "a double click is one check-in" , came.status === "fulfilled" && twice.status === "rejected" && twice.reason.code === "checkin_recent_visit" && twice.reason.visit_id === came.value.id , [ came , twice ] );
  const visit = came.value;
  check( "the visit" , visit.station === "Tester" && visit.children.length === 2 && visit.tags.length === 3 && visit.tags[ 0 ].extra === "Ana , Ben" && /^[A-Z0-9]{4}$/.test( visit.code ) , visit );
  const more = await ann.desk.checkIn( made.id , { children: [ ben.id ] , again: true } );
  check( "again, when someone says so" , more.children.length === 1 && more.code !== visit.code , more );
  check( "still offline" , ( await ann.store.sync.status() ).state === "offline" );
  check( "somebody has to be here" , ( await refused( ann.desk.checkIn( made.id , { children: [] , again: true } ) ) ) === "checkin_no_children" );
  const spare = await ann.desk.register( { parent_one: person( "Spare" , "Sample" ) } );
  check( "a merge needs the server" , ( await refused( ann.desk.merge( made.id , [ spare.id ] ) ) ) === "checkin_needs_server" );
  ann.net.down = false;
  await meet();
  check( "a second computer sees the check-in" , ( await refused( bob.desk.checkIn( made.id , { children: [ ana.id ] } ) ) ) === "checkin_recent_visit" );
  const day = bob.desk.day( bob.desk.today() );
  check( "today" , bob.desk.hereToday().some( ( row ) => row.id === made.id ) && day.visits.filter( ( each ) => each.family_id === made.id ).map( ( each ) => each.first_visit ).join() === "true,false" , day );

  // Undone, and put back.
  const record = await ann.desk.removeVisit( more.id );
  check( "a check-in undone" , ann.desk.index.visitsOf( made.id ).length === 1 );
  await ann.desk.putBackVisit( more.id , record );
  check( "and back" , ann.desk.visit( more.id ).code === more.code );
  await ann.desk.removeVisit( more.id );
  await meet();

  // Checked out on one computer while the other has no connection.
  await bob.desk.saveSettings( { "pickup.mode": "code_checkout" } );
  await meet();
  const typed = " " + visit.code.slice( 0 , 2 ).toLowerCase() + "-" + visit.code.slice( 2 ) + " ";
  check( "here now, by code and by name" , bob.desk.hereNow( typed ).length === 1 && bob.desk.hereNow( "ben" ).some( ( row ) => row.visit.id === visit.id ) && bob.desk.hereNow( "nobody atall" ).length === 0 );
  // The same code from another computer that was offline.
  const copy = await bob.desk.register( { parent_one: person( "Other" , "Family" ) , children: [ person( "Cy" , "" ) ] } );
  const clash = await bob.desk.checkIn( copy.id , { children: copy.record.children.map( ( each ) => each.id ) } );
  await bob.store.edit( "visits" , clash.id , ( now ) => ( { ...now , code: visit.code } ) );
  await meet();
  check( "a code given twice shows both families" , ann.desk.hereNow( visit.code ).map( ( row ) => row.visit.name ).sort().join() === "Marisol Testínez,Other Family" );
  ann.net.down = true;
  await ann.desk.checkOut( visit.id , [ ana.id ] , " Rosa Grande " );
  await bob.desk.checkOut( visit.id , [ ben.id ] );
  ann.net.down = false;
  await meet();
  for ( const at of [ ann , bob ] ) {
    const [ first , second ] = at.desk.visit( visit.id ).children;
    check( "two children picked up at two computers" , first.out_at && first.out_to === "Rosa Grande" && second.out_at && second.out_to === "" && at.desk.hereNow().every( ( row ) => row.visit.id !== visit.id ) , at.desk.visit( visit.id ).children );
  }
  await bob.desk.undoCheckOut( visit.id , [ ben.id ] );
  check( "a check-out undone" , bob.desk.hereNow( visit.code ).find( ( row ) => row.visit.id === visit.id ).children.map( ( each ) => each.id ).join() === ben.id );
  await bob.desk.saveSettings( { "pickup.mode": "off" } );
  const quiet = await bob.desk.checkIn( spare.id , { children: ( await bob.desk.update( spare.id , bob.desk.family( spare.id ).record , { ...bob.desk.family( spare.id ).record , children: [ person( "Di" , "" ) ] } ) ).record.children.map( ( each ) => each.id ) } );
  check( "no code when it is off" , quiet.code === "" , quiet );

  // Two forms open on one family at once, each changing another child.
  await meet();
  const form_ann = ann.desk.family( made.id ).record , form_bob = bob.desk.family( made.id ).record;
  const child = ( record , id , more ) => ( { ...record , children: record.children.map( ( each ) => ( each.id === id ? { ...each , ...more } : each ) ) } );
  await ann.desk.update( made.id , form_ann , child( form_ann , ana.id , { notes: "Peanuts" } ) );
  await meet();
  await bob.desk.update( made.id , form_bob , { ...child( form_bob , ben.id , { age: 2 } ) , barcodes: form_bob.barcodes.concat( "0042" ) } );
  await meet();
  const both = ann.desk.family( made.id ).record;
  check( "both forms are kept" , both.children[ 0 ].notes === "Peanuts" && both.children[ 1 ].age === 2 && both.barcodes[ 1 ] === "0042" && Object.keys( both.barcode_assigned ).length === 2 , both );
  // And the same without a connection.
  ann.net.down = bob.net.down = true;
  await ann.desk.update( made.id , both , child( both , ana.id , { notes: "Peanuts, eggs" } ) );
  await bob.desk.update( made.id , both , child( both , ben.id , { notes: "Naps late" } ) );
  ann.net.down = bob.net.down = false;
  await meet();
  await meet();
  for ( const at of [ ann , bob ] ) check( "two children edited offline" , at.desk.family( made.id ).record.children.map( ( each ) => each.notes ).join( "|" ) === "Peanuts, eggs|Naps late" , at.desk.family( made.id ).record.children );

  // One family registered twice, and merged while a computer that does not know
  // yet checks the other one in.
  const again = await ann.desk.register( { ...form , children: [ ...form.children , person( "Eve" , "" ) ] , barcodes: [ "0077" ] } );
  await meet();
  const group = bob.desk.duplicates().find( ( each ) => each.members.some( ( member ) => member.id === again.id ) );
  check( "a likely duplicate" , group && group.members.length === 2 && group.members[ 0 ].reasons.includes( "name" ) , group );
  check( "a user may not merge" , ( await refused( ann.desk.merge( made.id , [ again.id ] ) ) ) === "admin_only" && ann.desk.index.families.has( again.id ) );
  ann.net.down = true;
  const late = await ann.desk.checkIn( again.id , { children: [ again.record.children[ 2 ].id ] } );
  const merged = await bob.desk.merge( made.id , [ again.id ] );
  check( "merged" , merged.record.barcodes.join() === [ ...both.barcodes , "0077" ].join() && merged.record.children.map( ( each ) => each.first_name ).join() === "Ana,Ben,Eve" && !bob.desk.index.families.has( again.id ) , merged );
  ann.net.down = false;
  await meet();
  for ( const at of [ ann , bob ] ) check( "the late check-in is found" , at.desk.family( again.id ).id === made.id && at.desk.family( made.id ).visits.some( ( each ) => each.id === late.id ) );
  check( "gone is gone" , ( await refused( bob.desk.merge( made.id , [ "nobody" ] ) ) ) === "checkin_gone" );

  // A spreadsheet is a zip with something in it.
  for ( const file of [ bob.desk.exportFamilies() , bob.desk.exportHistory() , bob.desk.exportDay( bob.desk.today() ) , bob.desk.exportBarcodes() ] ) {
    check( "spreadsheet " + file.name , file.bytes[ 0 ] === 0x50 && file.bytes[ 1 ] === 0x4B && file.bytes.length > 1500 , file.bytes.length );
  }

  // Tidy up, and put the settings back.
  for ( const id of [ made.id , spare.id , copy.id ] ) {
    for ( const each of bob.desk.index.visitsOf( id ).slice() ) await bob.desk.removeVisit( each.id );
    await bob.desk.remove( id );
  }
  await bob.desk.saveSettings( before );
  await meet();
  check( "the desks are tidy" , !ann.desk.index.families.has( made.id ) && ann.desk.index.visitsOf( made.id ).length === 0 && ann.desk.pickup === before[ "pickup.mode" ] );
}

// The codes of families' phones, on two computers: ann a user's, bob an admin's.
async function phones( ann , bob ) {
  const { PhoneCode } = ann.page;
  const meet = async () => { for ( const at of [ bob , ann , bob ] ) { await at.sync(); await at.desk.refresh(); } };
  const seal = ( details ) => PhoneCode.seal( details , bob.desk.websiteKey.public );
  await meet();
  const before = bob.desk.settings().values;
  const signed = { sheet: PhoneCode.sheet( { parent_one: person( "Phona" , "Sample" , { phone_number: "937-555-0142" } ) , address: { city: "Dayton" } , children: [ { ...person( "Ana" , "" ) , age: 3 , sex: "female" , notes: "Peanuts" } ] , pickup: [ { name: "Rosa Grande" } ] } ) , edit: "000000000001" , sign_up: "0000000000aa" };
  check( "no website key yet" , ann.desk.websiteKey === null && ( await refused( ann.desk.readCode( "CI1-ABCD" ) ) ) === "checkin_no_website_key" );
  const pair = await PhoneCode.makeKey() , stranger = await PhoneCode.makeKey();
  check( "a website key that is not a pair is refused" , ( await refused( bob.desk.setWebsiteKey( stranger.private , pair.public ) ) ) === "checkin_website_key_wrong" && bob.desk.websiteKey === null );
  await bob.desk.setWebsiteKey( pair.private , pair.public );
  await meet();
  check( "the key reaches everyone" , ann.desk.websiteKey && ann.desk.websiteKey.private === bob.desk.websiteKey.private );

  // A sign-up, read offline.
  ann.net.down = true;
  const code = await ann.desk.readCode( await seal( signed ) );
  check( "nobody signed up with it yet" , ann.desk.signedUp( code ) === null );
  const made = await ann.desk.register( { ...PhoneCode.record( code.sheet ) , sign_up: code.sign_up , phone_edits: [ code.edit ] } );
  check( "a sign-up" , made.name === "Phona Sample" && made.record.children[ 0 ].notes === "Peanuts" && made.record.pickup[ 0 ].name === "Rosa Grande" , made );
  const again = await ann.desk.readCode( await seal( signed ) );
  check( "the same code finds them" , ann.desk.signedUp( again ).id === made.id && !Object.keys( ann.desk.phoneChanges( made.id , again ) ).length );

  // The same phone, with other answers.
  const known = PhoneCode.sheet( made.record );
  const change = { sheet: PhoneCode.changes( known , { ...known , "parent_one.phone_number": "" , "address.city": "Xenia" , "parent_one.first_name": "PHONA" , children: [ { ...known.children[ 0 ] , age: 4 } , { ...person( "Ben" , "" ) , id: "" , birth_date: "" , age: 1 , sex: "" , notes: "" } ] } ) , sign_up: signed.sign_up , edit: "000000000002" };
  const edited = await ann.desk.readCode( await seal( change ) );
  const asked = () => Object.keys( ann.desk.phoneChanges( made.id , edited ) ).sort().join();
  check( "what would change" , asked() === "address.city,children,parent_one.phone_number" , ann.desk.phoneChanges( made.id , edited ) );
  check( "nothing changed yet" , ann.desk.family( made.id ).record.parent_one.phone_number === "937-555-0142" );
  const done = await ann.desk.answerPhone( made.id , edited , asked().split( "," ) );
  const now = ann.desk.family( made.id ).record;
  check( "accepted" , now.parent_one.phone_number === "" && now.address.city === "Xenia" && now.children.length === 2 && now.children[ 0 ].id === made.record.children[ 0 ].id && now.children[ 0 ].age === 4 && now.children[ 1 ].id !== "" , now );
  check( "asked once" , asked() === "" );
  await ann.desk.update( made.id , done.after , done.before );
  check( "undone, and asked again" , ann.desk.family( made.id ).record.parent_one.phone_number === "937-555-0142" && asked().split( "," ).length === 3 , asked() );
  await ann.desk.answerPhone( made.id , edited , [ "address.city" ] );
  const some = ann.desk.family( made.id ).record;
  check( "all but what was unticked" , some.address.city === "Xenia" && some.children.length === 1 && some.parent_one.phone_number === "937-555-0142" && asked() === "" , some );
  ann.net.down = false;
  await meet();
  check( "the other computer does not ask either" , !Object.keys( bob.desk.phoneChanges( made.id , edited ) ).length && bob.desk.signedUp( code ).id === made.id );
  await bob.desk.remove( made.id );
  await bob.desk.saveSettings( before );
  await meet();
}

// Families' own links, on two computers and a phone that asks the website. ann
// is a user's computer, bob an admin's.
async function links( ann , bob , site ) {
  const { PhoneCode , CheckinPass } = ann.page;
  const share = async ( ...computers ) => { for ( const at of computers ) await at.desk.shareLinks(); };
  for ( const at of [ ann , bob ] ) { await at.sync(); await at.desk.refresh(); }
  const before = bob.desk.settings().values;
  await bob.desk.saveSettings( { "site.public_url": "https://example.org" } );
  await share( bob , ann );
  check( "passes have links" , ann.desk.linking() );

  // The phone: what it scanned, and the two calls it can make.
  const phone = async ( desk , id ) => {
    const text = CheckinPass.code( await desk.pass( id ) ) , secret = CheckinPass.secret( text );
    const keys = await PhoneCode.linkKeys( secret );
    const ask = async ( body ) => {
      const response = await fetch( site + "/link/" + keys.id , body ? { method: "POST" , headers: { "Content-Type": "application/json" , Origin: site } , body: JSON.stringify( body ) } : {} );
      return { status: response.status , reply: await response.json() };
    };
    return {
      text: text , secret: secret , ask: ask,
      card: async () => { const { status , reply } = await ask(); return status === 200 ? PhoneCode.openCard( keys , reply.card ) : null; },
      save: async ( edit , sheet ) => ask( { edit: await PhoneCode.sealEdit( keys , { sheet: sheet , edit: edit } ) } ),
      waits: async () => ( await ask() ).reply.edit !== "",
    };
  };
  const register = ( first_name ) => ann.desk.register( { parent_one: person( first_name , "Linkson" , { phone_number: "937-555-0143" } ) , address: { city: "Dayton" } , children: [ person( "Ana" , "" ) ] } );
  const made = await register( "Lina" );
  const lina = await phone( ann.desk , made.id );
  check( "nothing there before it is sent" , ( await lina.ask() ).status === 404 && ( await lina.save( "00000000000a" , { "address.city": "Xenia" } ) ).status === 404 );
  await share( ann );
  const card = await lina.card();
  check( "their details on their phone" , card && card.sheet[ "parent_one.phone_number" ] === "937-555-0143" && card.sheet.children[ 0 ].id === made.record.children[ 0 ].id && card.barcode === made.record.barcodes[ 0 ] , card );
  check( "which the server cannot read" , !Buffer.from( ( await lina.ask() ).reply.card , "base64url" ).toString( "latin1" ).includes( "Linkson" ) );
  await share( bob );
  check( "every computer makes the same link" , ( await phone( bob.desk , made.id ) ).secret === lina.secret );

  // Saved twice, and found by a scan without a network.
  await lina.save( "00000000000b" , { "address.city": "Fairborn" } );
  await lina.save( "00000000000c" , { "address.city": "Fairborn" , "parent_one.first_name": "Lena" , "parent_one.phone_number": "937-555-0144" } );
  await ann.desk.shareLinks( false );
  ann.net.down = true;
  check( "a scan finds them offline" , ann.desk.byLink( CheckinPass.secret( lina.text ) ).id === made.id && ann.desk.barcodeIn( lina.text ) === made.record.barcodes[ 0 ] && ann.desk.byLink( "A".repeat( 26 ) ) === null );
  let waiting = ann.desk.waitingEdit( made.id );
  check( "what they changed" , waiting && Object.keys( ann.desk.phoneChanges( made.id , waiting ) ).sort().join() === "address.city,parent_one.first_name,parent_one.phone_number" , waiting );
  check( "the record is as it was" , ann.desk.family( made.id ).name === "Lina Linkson" );
  await ann.desk.answerPhone( made.id , waiting , [ "address.city" , "parent_one.phone_number" ] );
  const record = ann.desk.family( made.id ).record;
  check( "some accepted, some not" , record.parent_one.phone_number === "937-555-0144" && record.parent_one.first_name === "Lina" && ann.desk.waitingEdit( made.id ) === null , record );

  // They save again before that computer is back.
  await lina.save( "00000000000d" , { "address.city": "Xenia" } );
  await share( bob );
  check( "a computer that is behind leaves it there" , await lina.waits() );
  ann.net.down = false;
  await share( ann );
  check( "the newer one still waits" , await lina.waits() && Object.keys( ann.desk.phoneChanges( made.id , ann.desk.waitingEdit( made.id ) ) ).join() === "address.city" , ann.desk.waitingEdit( made.id ) );
  const after = await lina.card();
  check( "their page follows" , after.sheet[ "address.city" ] === "Fairborn" && after.edit === "00000000000c" , after );
  await ann.desk.answerPhone( made.id , ann.desk.waitingEdit( made.id ) , [] );
  await share( ann );
  check( "ignored, and gone" , !await lina.waits() && ann.desk.family( made.id ).record.address.city === "Fairborn" );
  await share( bob );
  check( "the other computer does not ask either" , bob.desk.waitingEdit( made.id ) === null );
  const held = ( await lina.ask() ).reply.card;
  await share( ann , bob );
  check( "a card that did not change is not sent again" , ( await lina.ask() ).reply.card === held );

  // Merged: both links open one family. A new link ends both.
  const twin = await register( "Lino" );
  await share( ann , bob );
  const lino = await phone( ann.desk , twin.id );
  await lino.save( "00000000000e" , { "address.state": "OH" } );
  await bob.desk.merge( made.id , [ twin.id ] );
  await share( bob , ann );
  check( "a merged family's old link" , ( await lino.card() ).sheet[ "parent_one.first_name" ] === "Lina" && ann.desk.byLink( lino.secret ).id === made.id && ( await phone( ann.desk , made.id ) ).secret === lina.secret );
  waiting = ann.desk.waitingEdit( made.id );
  check( "with what they sent before" , waiting && ann.desk.phoneChanges( made.id , waiting )[ "address.state" ] === "OH" , waiting );
  await ann.desk.newLink( made.id );
  await share( ann , bob );
  const fresh = await phone( bob.desk , made.id );
  check( "a new link" , fresh.secret !== lina.secret && await fresh.card() && ( await lina.ask() ).status === 404 && ( await lino.ask() ).status === 404 && ann.desk.byLink( lina.secret ) === null && ann.desk.waitingEdit( made.id ) === null );

  // How the QR codes look, which only an admin's computer sends.
  const look = async () => JSON.parse( ( await ( await fetch( site + "/look" ) ).json() ).look || "{}" );
  await bob.desk.saveSettings( { "qr.center": "none" , "qr.color": "#1d4ed8" } );
  await ann.sync();
  await ann.desk.refresh();
  await share( ann );
  check( "a user's computer does not send the look" , ( await look() ).color !== "#1d4ed8" );
  await bob.desk.shareLinks( true , true );
  const shown = await look();
  check( "the look on the website" , shown.color === "#1d4ed8" && shown.center === "none" && shown.dots === "classy-rounded" , shown );

  // Without a website address there are no links, and a removed family has none.
  await bob.desk.saveSettings( { "site.public_url": "" } );
  await share( bob );
  check( "only the number" , ( await fresh.ask() ).status === 404 && CheckinPass.code( await bob.desk.pass( made.id ) ) === made.record.barcodes[ 0 ] );
  await bob.desk.saveSettings( { "site.public_url": "https://example.org" } );
  await share( bob );
  check( "links again" , await fresh.card() !== null );
  await bob.desk.remove( made.id );
  await share( bob );
  check( "a removed family's link" , ( await fresh.ask() ).status === 404 );
  await bob.desk.saveSettings( before );
  await share( bob , ann );
}

// The full copy, out and in again, on an admin's computer. other_key is not this
// check-in's.
async function files( bob , other_key ) {
  const { CheckinImport , CheckinCopy , DocsCrypto , DocsSync } = bob.page;
  const { desk } = bob;
  const all = async () => {
    const held = {};
    for ( const name of [ "families" , "visits" , "settings" ] ) held[ name ] = Object.fromEntries( ( await bob.store.list( name ) ).records.map( ( { id , data } ) => [ id , data ] ) );
    return held;
  };
  const run = ( plan ) => CheckinImport.run( desk , CheckinImport.steps( plan ) );
  await desk.refresh();

  // Left by an earlier check: a record this code does not know all of.
  check( "no copy without knowing all of it" , ( await refused( desk.exportCopy() ) ) === "checkin_newer" );
  for ( const { id , readable } of ( await bob.store.list( "families" ) ).records ) if ( !readable ) await bob.store.remove( "families" , id );
  for ( const { id } of ( await bob.store.list( "settings" ) ).records ) if ( id.startsWith( "check-" ) ) await bob.store.remove( "settings" , id );
  // Records of the plain store checks, which are no visits.
  const start = await all();

  const rosa = await desk.register( { parent_one: person( "Rosa" , "Importada" , { phone_number: "555-0199" } ) , address: { street: "12 Elm & \"Oak\" <St>" } , children: [ person( "Ana" , "" ) ] } );
  const twin = await desk.register( { parent_one: person( "Quentin" , "Zweig" , { phone_number: "555-0188" } ) } );
  const came = await desk.checkIn( rosa.id , { children: rosa.record.children.map( ( each ) => each.id ) } );
  await desk.saveSettings( { "pickup.mode": "code" } );
  await bob.sync();
  await desk.refresh();
  const whole = await all();
  const copy = await desk.exportCopy();
  check( "a copy of all" , copy.broken === 0 && copy.counts.families === Object.keys( whole.families ).length && !new TextDecoder().decode( copy.bytes ).includes( "Importada" ) , copy.counts );
  const box = CheckinCopy.read( copy.bytes ) , own = bob.store.client.scope;
  const open = async () => CheckinImport.copy( await CheckinCopy.open( box , own ) , desk );
  let plan = await open();
  check( "nothing to put back" , !CheckinImport.steps( plan ).length && !plan.asks.length && !plan.left.length , plan );
  check( "another key does not open it" , !CheckinCopy.fits( box , DocsCrypto.parseToken( other_key ) ) && ( await refused( CheckinCopy.open( box , DocsCrypto.parseToken( other_key ) ) ) ) === "copy_key" );
  const read = ( bytes ) => refused( ( async () => CheckinCopy.read( bytes ) )() );
  check( "a cut copy" , ( await read( copy.bytes.slice( 0 , -500 ) ) ) === "copy_damaged" && ( await read( desk.exportFamilies().bytes ) ) === "copy_unknown" && ( await read( new TextEncoder().encode( "{}" ) ) ) === "copy_unknown" );
  const middle = Math.floor( box.body.length / 2 );
  const bent = { ...box , body: box.body.slice( 0 , middle ) + ( box.body[ middle ] === "A" ? "B" : "A" ) + box.body.slice( middle + 1 ) };
  check( "a changed copy" , ( await refused( CheckinCopy.open( bent , own ) ) ) === "copy_damaged" );
  for ( const name of [ "visits" , "families" , "settings" ] ) for ( const id of Object.keys( whole[ name ] ) ) if ( id !== twin.id ) await desk.store.remove( name , id );
  await desk.refresh();
  const held = desk.family( twin.id ).record;
  await desk.update( twin.id , held , { ...held , address: { ...held.address , city: "Xenia" } } );
  plan = await open();
  check( "all but one is missing" , plan.asks.length === 1 && plan.asks[ 0 ].id === twin.id && plan.asks[ 0 ].differences.map( ( each ) => each.path ).join() === "address.city" , plan.asks );
  await run( plan );
  const back = await all();
  check( "it stays as it is here" , back.families[ twin.id ].address.city === "Xenia" );
  const rest = structuredClone( whole );
  delete back.families[ twin.id ];
  delete rest.families[ twin.id ];
  check( "the rest is back as it was" , DocsSync.same( back , rest ) && !plan.left.length , plan.left );
  plan = await open();
  plan.asks[ 0 ].choice = CheckinImport.ADD;
  const saved = await run( plan );
  check( "unless the copy's is picked" , saved.done.length === 1 && DocsSync.same( await all() , whole ) );
  await CheckinImport.undo( desk , saved.done );
  check( "and that can be undone" , desk.family( twin.id ).record.address.city === "Xenia" );

  // A family merged into another after the copy stays merged.
  await bob.sync();
  await desk.refresh();
  await desk.merge( rosa.id , [ twin.id ] );
  plan = await open();
  check( "merged stays merged" , plan.merged === 1 && !plan.missing.families.length , plan );

  await desk.removeVisit( came.id );
  await desk.remove( rosa.id );
  await desk.saveSettings( { "pickup.mode": "off" } );
  await bob.sync();
  check( "all of it was sent" , ( await bob.store.sync.pending() ).length === 0 && Object.keys( start.families ).length === Object.keys( ( await all() ).families ).length );
}

async function main() {
  const [ base , site_url , admin_link , user_link , key_file ] = process.argv.slice( 2 );
  if ( !user_link ) throw new Error( "usage: check_checkin.js <app url> <website url> <owner login link> <user login link> [file for the key]" );
  let text = "";

  const signIn = async ( page , link ) => {
    let cookie = "";
    const ask = async ( url , options = {} ) => {
      const response = await fetch( base + url , { ...options , headers: { "Content-Type": "application/json" , ...options.headers , Cookie: cookie } } );
      const set = response.headers.getSetCookie().map( ( each ) => each.split( ";" )[ 0 ] );
      if ( set.length ) cookie = set.join( "; " );
      return response;
    };
    await ask( "/api/login" , { method: "POST" , body: JSON.stringify( { credential: decodeURIComponent( link.split( "/login/" ).pop().split( "#" )[ 0 ] ) } ) } );
    const me = await ( await ask( "/api/me" ) ).json();
    if ( !me.authenticated ) throw new Error( "a login link did not work" );
    return { ask , me };
  };

  // One computer: its own page, so its own clock, and a network to cut.
  const computer = async ( session , options = {} ) => {
    const page = await load( { Api: { csrfToken: session.me.csrf_token } , Changes: { watch: () => () => {} } , Date: options.Date || Date } );
    const net = { down: false , lose: false };
    const api = new page.CheckinApi( { key: page.CheckinKeys.idOf( options.key || text ) , send: async ( url , init ) => {
      if ( net.down ) throw new Error( "down" );
      const response = await session.ask( url , init );
      if ( net.lose && url.endsWith( "/batch" ) ) { net.lose = false; net.down = true; await response.text(); throw new Error( "lost" ); }
      return response;
    } } );
    api.firstWait = 5;
    api.retries = 0;
    const stores = options.stores || { sync: new page.SyncMemory() , notes: new Kept() };
    const store = new page.CheckinStore( page.CheckinStore.keyIn( options.key || text ) , api , stores );
    await store.start();
    await store.sync.sync();
    const read = async ( id , collection = "families" ) => { const found = await store.sync.get( collection , id ); return found && found.value.data; };
    const own = new Map();
    const desk = new page.CheckinDesk( { store: store , who: "Tester" , links: true , kept: { getItem: ( name ) => own.get( name ) || null , setItem: ( name , value ) => own.set( name , value ) } } );
    return { page , net , api , store , stores , read , desk , sync: () => store.sync.sync() , notes: () => store.notes.list() };
  };

  const first = await load();
  const admin = await signIn( first , admin_link ) , user = await signIn( first , user_link );
  const { DocsSync , DocsCrypto , CheckinStore , CheckinKeys , CheckinVault , CheckinRecords } = first;

  // What api.js has for the checkin.
  const post = async ( path , body ) => {
    const response = await admin.ask( path , { method: "POST" , body: JSON.stringify( { ...body , csrf_token: admin.me.csrf_token } ) } );
    const payload = await response.json();
    if ( !response.ok ) throw Object.assign( new Error( payload.error ) , { status: response.status } );
    return payload;
  };
  const calls = {
    startCheckinKey: ( locks ) => post( "/api/admin/checkin/key" , { locks: locks } ),
    stageCheckinKey: ( id , docs ) => post( "/api/admin/checkin/key/records" , { key_id: id , docs: docs } ),
    commitCheckinKey: ( id ) => post( "/api/admin/checkin/key/commit" , { key_id: id } ),
  };
  const made = CheckinKeys.make();
  text = made.token;
  check( "the app is made" , ( await post( "/api/admin/checkin" , { locks: made.locks } ) ).key_id === made.id && made.id === CheckinKeys.idOf( text ) );
  check( "only once" , ( await refused( post( "/api/admin/checkin" , { locks: CheckinKeys.make().locks } ) ) ) === "checkin_exists" );
  check( "the key is an encryption key" , CheckinStore.keyIn( text ) === text );
  check( "a cut key is none" , CheckinStore.keyIn( text.slice( 0 , -9 ) ) === "" && CheckinStore.keyIn( "nonsense" ) === "" );

  let ann = await computer( user ) , bob = await computer( admin );
  const family = ( more ) => ( { first_name: "Testina" , last_name: "Sample" , phone: "555-0100" , barcodes: [] , notes: "" , ...more } );

  // Offline on one, then there on the other.
  ann.net.down = true;
  const id = await ann.store.create( "families" , family() );
  await ann.sync();
  check( "offline" , ( await ann.store.sync.status() ).state === "offline" && ( await ann.read( id ) ).phone === "555-0100" );
  ann.net.down = false;
  await ann.sync();
  await bob.sync();
  check( "there" , DocsSync.same( await bob.read( id ) , family() ) , await bob.store.sync.status() );

  // Different fields: both stay, with nothing to show.
  await ann.store.edit( "families" , id , ( now ) => ( { ...now , phone: "555-0101" } ) );
  await bob.store.edit( "families" , id , ( now ) => ( { ...now , notes: "side door" } ) );
  for ( const at of [ ann , bob , ann ] ) await at.sync();
  for ( const at of [ ann , bob ] ) check( "both edits" , DocsSync.same( await at.read( id ) , family( { phone: "555-0101" , notes: "side door" } ) ) , await at.read( id ) );
  check( "no note" , ( await ann.notes() ).length === 0 && ( await bob.notes() ).length === 0 );

  // The same field: the later edit wins, whoever sends last.
  const meet = async ( early , late , name ) => {
    early.net.down = late.net.down = true;
    await early.store.edit( "families" , id , ( now ) => ( { ...now , phone: name + " early" } ) );
    await new Promise( ( resolve ) => setTimeout( resolve , 20 ) );
    await late.store.edit( "families" , id , ( now ) => ( { ...now , phone: name + " late" } ) );
    // What each save started by itself ends first, so the test says who sends.
    for ( const at of [ early , late ] ) await at.sync();
    early.net.down = late.net.down = false;
  };
  await meet( ann , bob , "one" );
  for ( const at of [ bob , ann , bob ] ) await at.sync();
  check( "later wins when it was sent first" , ( await ann.read( id ) ).phone === "one late" && ( await bob.read( id ) ).phone === "one late" , await ann.read( id ) );
  let notes = await ann.notes();
  check( "the other is shown" , notes.length === 1 && notes[ 0 ].fields[ 0 ].path === "phone" && notes[ 0 ].fields[ 0 ].dropped === "one early" && notes[ 0 ].fields[ 0 ].kept === "one late" , notes );
  await meet( ann , bob , "two" );
  for ( const at of [ ann , bob , ann ] ) await at.sync();
  check( "later wins when it was sent last" , ( await ann.read( id ) ).phone === "two late" && ( await bob.read( id ) ).phone === "two late" );
  notes = await bob.notes();
  check( "and shown there" , notes.length === 1 && notes[ 0 ].fields[ 0 ].dropped === "two early" , notes );
  await bob.store.notes.remove( notes[ 0 ].key );
  check( "dismissed" , ( await bob.notes() ).length === 0 );
  check( "a note is sealed" , !JSON.stringify( Array.from( ann.stores.notes.rows ) ).includes( "early" ) );

  // A clock an hour fast is put right by the server's.
  class Fast extends Date {
    constructor( ...args ) { if ( args.length ) super( ...args ); else super( Date.now() + 3600000 ); }
    static now() { return Date.now() + 3600000; }
  }
  const cat = await computer( user , { Date: Fast } );
  check( "the clock is put right" , Math.abs( cat.page.CheckinClock.now() - Date.now() ) < 3000 , cat.page.CheckinClock.now() - Date.now() );
  await meet( cat , bob , "three" );
  await new Promise( ( resolve ) => setTimeout( resolve , 1500 ) );
  await bob.store.edit( "families" , id , ( now ) => ( { ...now , phone: "three latest" } ) );
  for ( const at of [ cat , bob , cat ] ) await at.sync();
  check( "a fast clock does not win" , ( await cat.read( id ) ).phone === "three latest" , await cat.read( id ) );

  // Settings: the later one whole.
  const dee = await computer( admin );
  const setting = "check-" + DocsCrypto.newId();
  await dee.store.create( "settings" , { a: 1 , b: 1 } , setting );
  for ( const at of [ dee , bob ] ) await at.sync();
  await dee.store.edit( "settings" , setting , () => ( { a: 2 , b: 1 } ) );
  await new Promise( ( resolve ) => setTimeout( resolve , 20 ) );
  await bob.store.edit( "settings" , setting , () => ( { a: 1 , b: 2 } ) );
  for ( const at of [ dee , bob , dee ] ) await at.sync();
  check( "a setting is whole" , DocsSync.same( await dee.read( setting , "settings" ) , { a: 1 , b: 2 } ) , await dee.read( setting , "settings" ) );
  // The server takes none from anyone who is not an admin.
  await ann.sync();
  await ann.store.edit( "settings" , setting , () => ( { a: 9 , b: 9 } ) );
  for ( const at of [ ann , bob , ann ] ) await at.sync();
  const stuck = await ann.store.sync.pending();
  check( "a user changes no setting" , stuck.length === 1 && stuck[ 0 ].error === "admin_only" && DocsSync.same( await bob.read( setting , "settings" ) , { a: 1 , b: 2 } ) , stuck );
  await ann.store.sync.discard( "settings" , setting );
  check( "given up, the admin's is back" , DocsSync.same( await ann.read( setting , "settings" ) , { a: 1 , b: 2 } ) , await ann.read( setting , "settings" ) );

  // One family checked in on both computers.
  const visit = { family_id: id , day: "2026-01-02" , at: "2026-01-02T15:00:00Z" , children: [ { id: "one" , name: "Ana" } ] };
  const other = await bob.store.create( "families" , family( { first_name: "Other" , barcodes: [ "900001" ] } ) );
  await ann.store.edit( "families" , id , ( now ) => ( { ...now , barcodes: [ "900001" ] } ) );
  const visits = [ await ann.store.create( "visits" , visit ) , await bob.store.create( "visits" , visit ) ];
  for ( const at of [ ann , bob , ann ] ) await at.sync();
  const stayed = ( await ann.store.list( "visits" ) ).records.map( ( each ) => each.id );
  check( "both check-ins stay" , visits.every( ( each ) => stayed.includes( each ) ) );

  // A reply lost after the save: it lands once.
  ann.net.lose = true;
  const lost = await ann.store.create( "families" , family( { first_name: "Lost" } ) );
  await ann.sync();
  check( "it waits for its answer" , ( await ann.store.sync.pending() ).length === 1 );
  ann.net.down = false;
  await ann.sync();
  await bob.sync();
  check( "and lands once" , ( await ann.store.sync.pending() ).length === 0 && ( await bob.read( lost ) ).first_name === "Lost" );

  // A user's delete of a family is refused and holds nothing else back.
  await ann.store.remove( "families" , lost );
  await ann.store.edit( "families" , other , ( now ) => ( { ...now , notes: "after" } ) );
  await ann.sync();
  let waiting = await ann.store.sync.pending();
  check( "only an admin deletes a family" , waiting.length === 1 && waiting[ 0 ].error === "admin_only" , waiting );
  await ann.store.sync.discard( "families" , lost );
  check( "given up, it is back" , ( await ann.read( lost ) ).first_name === "Lost" );
  await bob.sync();
  check( "the rest went" , ( await bob.read( other ) ).notes === "after" );

  // Deleted by the admin while edited elsewhere: it stays deleted, and the
  // edit is shown.
  await bob.store.remove( "families" , lost );
  await bob.sync();
  await ann.store.edit( "families" , lost , ( now ) => ( { ...now , notes: "too late" } ) );
  await ann.sync();
  notes = await ann.notes();
  check( "stays deleted" , ( await ann.read( lost ) ) === null && ( await ann.store.sync.pending() ).length === 0 );
  check( "the dropped edit is shown" , notes.some( ( note ) => note.id === lost && note.deleted && note.fields[ 0 ].dropped.notes === "too late" ) , notes );
  check( "an edit of it says so" , ( await refused( ann.store.edit( "families" , lost , ( now ) => ( { ...now , notes: "x" } ) ) ) ) === "checkin_gone" );

  // A record from newer code is shown and never written over.
  await bob.store.sync.put( "families" , other , { v: 2 , at: CheckinRecords.wrap( 0 ).at , data: family( { first_name: "Newer" } ) } );
  await ann.store.edit( "families" , other , ( now ) => ( { ...now , notes: "old code" } ) );
  await bob.sync();
  await ann.sync();
  waiting = await ann.store.sync.pending();
  check( "a newer format is left alone" , waiting.length === 1 && waiting[ 0 ].error === "checkin_newer" , waiting );
  await ann.store.sync.discard( "families" , other );
  check( "and cannot be edited" , ( await refused( ann.store.edit( "families" , other , ( now ) => ( { ...now , notes: "x" } ) ) ) ) === "checkin_newer" );

  // The server was restored from a backup: all of it is fetched again, and
  // what waits stays.
  ann.net.down = true;
  const kept = await ann.store.create( "families" , family( { first_name: "Kept" } ) );
  await ann.store.close();
  await ann.stores.sync.change( async ( tx ) => tx.put( "meta" , "at" , { ...( await tx.get( "meta" , "at" ) ) , feed: "another run" , since: 999999 } ) );
  const again = await computer( user , { stores: ann.stores } );
  await bob.sync();
  check( "after a restore" , ( await bob.read( kept ) ).first_name === "Kept" && ( await again.read( id ) ) !== null && ( await again.store.sync.pending() ).length === 0 , await again.store.sync.status() );

  await desks( await computer( user ) , await computer( admin ) );
  await phones( await computer( user ) , await computer( admin ) );
  await links( await computer( user ) , await computer( admin ) , site_url );
  await files( await computer( admin ) , CheckinKeys.make().token );

  // The encryption key is replaced while another computer saves: that is kept too,
  // and only the new key opens or saves anything afterwards.
  const cut = await computer( admin , { key: CheckinKeys.make().token } );
  check( "some other key" , ( await cut.store.sync.status() ).error === "checkin_key_replaced" , await cut.store.sync.status() );
  const dan = await computer( user ) , eve = await computer( admin );
  const extra = await eve.store.create( "families" , family( { first_name: "Extra" } ) );
  await eve.sync();
  const before = ( await eve.store.list( "families" ) ).records.length;
  const { CheckinKeys: hers } = eve.page;
  hers.firstWait = 5;
  const next = hers.make();
  let meanwhile = "";
  await hers.replace( { store: eve.store , made: next , admin: { ...calls , commitCheckinKey: async ( id_next ) => {
    if ( !meanwhile ) {
      meanwhile = await dan.store.create( "families" , family( { first_name: "Meanwhile" } ) );
      await dan.store.edit( "families" , id , ( now ) => ( { ...now , notes: "during" } ) );
      await eve.store.remove( "families" , extra );
      await dan.sync();
      await eve.sync();
    }
    return calls.commitCheckinKey( id_next );
  } } } );
  await dan.store.create( "families" , family( { first_name: "Too late" } ) );
  await dan.sync();
  const told = await dan.store.sync.status();
  check( "the old key is told" , told.state === "error" && told.error === "checkin_key_replaced" && told.pending === 1 , told );
  text = next.token;
  ann = await computer( user );
  bob = await computer( admin );
  const after = await bob.store.list( "families" );
  check( "everything opens with the new one" , after.broken === 0 && after.records.length === before && ( await bob.read( meanwhile ) ).first_name === "Meanwhile" && ( await bob.read( id ) ).notes === "during" && ( await bob.read( extra ) ) === null , after );
  await bob.store.edit( "families" , id , ( now ) => ( { ...now , notes: "after" } ) );
  await bob.sync();
  await ann.sync();
  check( "and work goes on" , ( await ann.read( id ) ).notes === "after" );

  // The PIN.
  const kept_keys = new Kept();
  const vault = new CheckinVault( kept_keys );
  const half = CheckinStore.keyIn( text );
  const started = Date.now();
  await vault.save( half , "0042" );
  const took = Date.now() - started;
  check( "a PIN is 4 digits" , ( await refused( vault.save( half , "42" ) ) ) === "pin_format" && ( await refused( vault.open( "abcd" ) ) ) === "pin_format" );
  check( "the right PIN" , ( await vault.open( "0042" ) ) === half );
  for ( let n = 1; n < CheckinVault.TRIES; n++ ) {
    const error = await vault.open( "9999" ).catch( ( caught ) => caught );
    check( "tries left" , error.code === "pin_wrong" && error.left === CheckinVault.TRIES - n , { n , left: error.left } );
    if ( n === 4 ) { await vault.open( "0042" ); for ( let m = 0; m < n; m++ ) await refused( vault.open( "9999" ) ); }
  }
  check( "the last wrong one erases" , ( await refused( vault.open( "9999" ) ) ) === "pin_erased" && !( await vault.has() ) && ( await refused( vault.open( "0042" ) ) ) === "pin_erased" );
  // A page closed during every check still uses up the tries.
  await vault.save( half , "0042" );
  await kept_keys.update( "key" , ( now ) => ( { ...now , tries: CheckinVault.TRIES } ) );
  check( "a reload wins no try" , ( await refused( vault.open( "0042" ) ) ) === "pin_erased" && !( await vault.has() ) );
  await vault.save( half , "0042" );

  // Tidy up.
  await bob.sync();
  for ( const each of visits ) await bob.store.remove( "visits" , each );
  for ( const each of [ id , other , kept , meanwhile ] ) await bob.store.remove( "families" , each );
  await bob.store.remove( "settings" , setting );
  await bob.sync();
  check( "tidied up" , ( await bob.store.sync.pending() ).length === 0 , await bob.store.sync.pending() );

  if ( key_file ) fs.writeFileSync( key_file , text + "\n" , { mode: 0o600 } );
  if ( failed ) throw new Error( failed + " failed" );
  console.log( "ok: offline, merged, flagged, refused, restored, checked in and locked out (PIN " + took + " ms)" );
}

main().then( () => process.exit( 0 ) , ( error ) => {
  console.error( error );
  process.exit( 1 );
} );
