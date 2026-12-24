#!/usr/bin/env node
// Checks the rules of the records, the search, the tags, the settings and the
// spreadsheets with invented families. It needs no server.
//
//   node scripts/check_rules.js
"use strict";
const fs = require( "fs" );
const path = require( "path" );
const { load } = require( "./checkin_page.js" );

let failed = 0 , passed = 0;
function check( name , ok , more ) {
  if ( ok ) { passed += 1; return; }
  failed += 1;
  console.error( "FAIL " + name + ( more === undefined ? "" : " " + JSON.stringify( more ) ) );
}
const same = ( a , b ) => JSON.stringify( a ) === JSON.stringify( b );
const refused = ( run ) => { try { run(); return ""; } catch ( error ) { return error.code || String( error ); } };

async function main() {
  const { CheckinDays , CheckinText , CheckinRules , CheckinSettings , CheckinIndex , CheckinExport , CheckinTag , CheckinLook , DocsSync } = await load();
  const ZONE = "America/New_York" , NOW = "2026-06-28T14:30:00.000Z" , TODAY = "2026-06-28";
  const about = { now: NOW , taken: () => false , threshold: 3 };
  const make = ( more = {} ) => CheckinRules.prepare( {
    parent_one: { first_name: " mária " , last_name: "TESTÍNEZ" , phone_number: "937-555-0142" , email_address: "maria@example.com" },
    parent_two: { first_name: "juan" , last_name: "testínez" },
    address: { street: "12 Elm St" , city: "Dayton" , state: "OH" , zipcode: "01234" },
    children: [ { first_name: "ana" , last_name: "testínez" , birth_date: "2022-06-29" , notes: "Peanuts" } , { first_name: "ben" , age: 2 } , { first_name: "  " } ],
    pickup: [ { name: "rosa grande" } , { name: "" } ],
    barcodes: [ " 0042 " , "0042" , "" ],
    created_at: NOW , ...more,
  } , null , about );

  // ---- days ----
  check( "a day is the check-in's, not the computer's" , CheckinDays.key( "2026-06-28T03:59:00Z" , ZONE ) === "2026-06-27" && CheckinDays.key( "2026-06-28T04:00:00Z" , ZONE ) === TODAY );
  check( "a day in winter" , CheckinDays.key( "2026-01-02T04:59:00Z" , ZONE ) === "2026-01-01" && CheckinDays.key( "2026-01-02T05:00:00Z" , ZONE ) === "2026-01-02" );
  check( "a day's label comes back" , CheckinDays.parse( CheckinDays.label( TODAY ) ) === TODAY && CheckinDays.parse( "2026-02-30" ) === "" );

  // ---- a record ----
  const family = make() , [ ana , ben ] = family.children;
  check( "names are tidied" , CheckinRules.full( family.parent_one ) === "Mária Testínez" && ana.first_name === "Ana" && family.pickup[ 0 ].name === "Rosa Grande" , family );
  check( "empty rows go" , family.children.length === 2 && family.pickup.length === 1 && same( family.barcodes , [ "0042" ] ) );
  check( "each child has an id" , /^[0-9a-f]{16}$/.test( ana.id ) && ana.id !== ben.id );
  check( "a barcode is dated" , family.barcode_assigned[ "0042" ] === NOW );
  check( "one without a card gets a number" , /^9\d{9}$/.test( make( { barcodes: [] } ).barcodes[ 0 ] ) );
  check( "somebody needs a name" , refused( () => CheckinRules.prepare( { address: { city: "Dayton" } } , null , about ) ) === "checkin_name_needed" );
  check( "a wrong shape is refused" , [ { children: "x" } , { parent_one: [] } , { barcodes: [ 1 ] } , { children: [ { age: "2" } ] } ].every( ( each ) => refused( () => CheckinRules.family( each ) ) === "checkin_invalid" ) );
  check( "an unknown field stays" , make( { later: 1 } ).later === 1 );
  const named = ( one , two , children = [] ) => CheckinRules.name( CheckinRules.family( { parent_one: one , parent_two: two , children: children } ) );
  check( "the family's name" , named( { first_name: "Ann" , last_name: "Lee" } , { first_name: "Bob" , last_name: "Lee" } ) === "Ann & Bob Lee" && named( { first_name: "Ann" , last_name: "Lee" } , { first_name: "Bob" , last_name: "Ray" } ) === "Ann Lee & Bob Ray" && named( { first_name: "Ann" } ) === "Ann" && named( {} , {} , [ { first_name: "Cy" } , { first_name: "Di" } ] ) === "Cy, Di" );
  check( "an age by the birth date" , CheckinRules.age( ana , TODAY ) === 3 && CheckinRules.age( ana , "2026-06-29" ) === 4 && CheckinRules.age( ben , TODAY ) === 2 && CheckinRules.age( { birth_date: "" , age: -1 } , TODAY ) === -1 );

  // ---- tags and visits ----
  const visit = CheckinRules.newVisit( { family_id: "f1" , record: family , ids: [ ana.id , ben.id ] , at: NOW , zone: ZONE , station: "Desk" } );
  check( "one tag for the parent, one for each child" , same( visit.tags , [ { main: "Mária and Juan Testínez" , extra: "Ana , Ben" } , { main: "Ana" , extra: "" } , { main: "Ben" , extra: "" } ] ) , visit.tags );
  const one = CheckinRules.newVisit( { family_id: "f1" , record: family , ids: [ ben.id ] , at: NOW , zone: ZONE , code: "CDFG" } );
  check( "only who is here" , same( one.tags , [ { main: "Mária and Juan Testínez" , extra: "Ben" } , { main: "Ben" , extra: "" } ] ) && one.children.length === 1 && one.children[ 0 ].out_at === "" && one.day === TODAY && one.code === "CDFG" , one );
  check( "notes are not in a visit" , !JSON.stringify( visit ).includes( "Peanuts" ) );
  check( "nobody is no visit" , refused( () => CheckinRules.newVisit( { family_id: "f1" , record: family , ids: [ "x" ] , at: NOW , zone: ZONE } ) ) === "checkin_no_children" );
  const codes = Array.from( { length: 2000 } , () => CheckinRules.mintCode( () => false ) );
  check( "a code" , codes.every( ( code ) => /^[CDFGHJKMNPQRTVWXY34679]{4}$/.test( code ) ) && new Set( codes ).size > 1950 );
  let asked = 0;
  check( "a code of today is not given twice" , CheckinRules.mintCode( () => ( asked += 1 ) < 5 ).length === 4 && asked === 5 && refused( () => CheckinRules.mintCode( () => true ) ) === "checkin_no_code" );
  check( "a code as it is typed" , CheckinRules.codeIn( " cd-f g" ) === "CDFG" );

  // ---- where a tag's text goes ----
  const measure = ( text ) => Array.from( text ).length * 0.5;
  const looks = [ { width: 4 , height: 2.25 } , { width: 2.25 , height: 4 } , { width: 3.5 , height: 1.1 } , { width: 0.5 , height: 0.5 } ];
  for ( const look of looks ) for ( const logo of [ "" , "x" ] ) for ( const tag of [ { main: "Al" } , { main: "Testínez" , extra: "Ana, Ben, Christopher, Dee" , code: "CDFG" } , { main: "Wolfeschlegelsteinhausen" , extra: "Bo" } , { main: "" , extra: "" , code: "CDFG" } ] ) {
    const made = CheckinTag.layout( tag , { ...look , logo: logo } , measure );
    const inside = made.lines.every( ( { text , size , x , y } ) => size > 0 && x - measure( text ) * size / 2 > -1e-9 && x + measure( text ) * size / 2 < look.width + 1e-9 && y - size * 0.8 > -1e-9 && y + size * 0.25 < look.height + 1e-9 );
    check( "a tag stays on the label" , inside && Boolean( made.logo ) === Boolean( logo ) , { tag , look , made } );
  }
  const near = ( got , want ) => Math.abs( got - want ) < 1e-9;
  const alone = CheckinTag.layout( { main: "Ana" } , { width: 4 , height: 2.25 , logo: "x" } , measure );
  check( "a child's tag" , alone.lines.length === 1 && near( alone.lines[ 0 ].size * 72 , 40 ) && near( alone.lines[ 0 ].y , 0.4625 + 20 / 72 ) && near( alone.logo.x , 1.1125 ) && near( alone.logo.y , 1.0875 ) , alone );
  const under = CheckinTag.layout( { main: "Ann and Bob Lee" , extra: "Ana , Ben" } , { width: 4 , height: 2.25 , logo: "x" } , measure ).lines;
  check( "the parents' tag" , under.length === 2 && near( under[ 0 ].size , 3.8 / 7.5 ) && near( under[ 1 ].size , under[ 0 ].size * 0.4 ) && near( under[ 1 ].y , 1.09375 - under[ 1 ].size / 2 ) , under );
  check( "turned, the sides change places" , same( CheckinTag.reading( { width: 2.25 , height: 4 , rotation: "90" } ) , { width: 4 , height: 2.25 } ) && same( CheckinTag.reading( { width: 2.25 , height: 4 , rotation: "180" } ) , { width: 2.25 , height: 4 } ) );

  // ---- edits on two computers ----
  const edited = ( change ) => { const copy = structuredClone( family ); change( copy ); return copy; };
  const merge = ( mine , theirs , clashes = [] ) => DocsSync.mergeFields( { base: family , mine: mine , theirs: theirs , clashes: clashes } );
  const both = merge( edited( ( each ) => { each.children[ 0 ].notes = "Peanuts, eggs"; } ) , edited( ( each ) => { each.children[ 1 ].last_name = "Grande"; each.address.city = "Xenia"; } ) );
  check( "edits to two children are both kept" , both.children.length === 2 && both.children[ 0 ].notes === "Peanuts, eggs" && both.children[ 1 ].last_name === "Grande" && both.address.city === "Xenia" , both.children );
  const cy = { ...ben , id: "00000000000000cc" , first_name: "Cy" } , di = { ...ben , id: "00000000000000dd" , first_name: "Di" };
  const added = merge( edited( ( each ) => { each.children.push( cy ); } ) , edited( ( each ) => { each.children.push( di ); each.children[ 0 ].notes = ""; } ) );
  check( "a child added on each" , added.children.map( ( each ) => each.first_name ).sort().join() === "Ana,Ben,Cy,Di" && added.children.find( ( each ) => each.id === ana.id ).notes === "" , added.children );
  const less = merge( edited( ( each ) => { each.children.pop(); } ) , edited( ( each ) => { each.children[ 0 ].notes = "None"; } ) );
  check( "a child removed on one" , less.children.length === 1 && less.children[ 0 ].notes === "None" , less.children );

  // ---- one family from two ----
  const twin = make( { parent_one: { first_name: "Maria" , last_name: "Testinez" , phone_number: "555-0177" } , parent_two: { first_name: "Olga" , last_name: "Else" , phone_number: "555-0188" } , children: [ { first_name: "ANA" , birth_date: "2022-06-29" , sex: "female" } , { first_name: "Cy" } ] , pickup: [ { name: "Rosa Grande" , phone_number: "555-0199" } ] , barcodes: [ "77" ] , created_at: "2025-01-01T00:00:00Z" } );
  const merged = CheckinRules.merge( family , [ twin ] , about );
  check( "a merge keeps its own details" , merged.parent_one.phone_number === "937-555-0142" && merged.created_at === "2025-01-01T00:00:00Z" && same( merged.barcodes , [ "0042" , "77" ] ) , merged );
  check( "and adds the others' people" , merged.children.map( ( each ) => each.first_name ).join() === "Ana,Ben,Cy" && merged.children[ 0 ].id === ana.id && merged.children[ 0 ].sex === "female" && merged.children[ 0 ].notes === "Peanuts" , merged.children );
  check( "a parent without room may pick up" , merged.pickup.map( ( each ) => each.name + each.phone_number ).join() === "Rosa Grande555-0199,Olga Else555-0188" , merged.pickup );

  // ---- finding ----
  const other = make( { parent_one: { first_name: "Bo" , last_name: "Pearson" , phone_number: "555-0100" } , parent_two: {} , children: [ { first_name: "Zoë" } ] , pickup: [] , barcodes: [ "0042" ] } );
  const at = ( day , hour ) => day + "T" + hour + ":00:00Z";
  const visits = [
    { id: "v1" , data: CheckinRules.newVisit( { family_id: "f1" , record: family , ids: [ ana.id ] , at: at( "2026-06-21" , 14 ) , zone: ZONE } ) },
    { id: "v2" , data: { ...visit , code: "CDFG" } },
    { id: "v3" , data: CheckinRules.newVisit( { family_id: "gone" , record: twin , ids: [ twin.children[ 0 ].id ] , at: at( TODAY , 15 ) , zone: ZONE } ) },
    { id: "v4" , data: CheckinRules.newVisit( { family_id: "nobody" , record: other , ids: [ other.children[ 0 ].id ] , at: at( TODAY , 15 ) , zone: ZONE } ) },
  ];
  const index = new CheckinIndex( { families: [ { id: "f1" , data: { ...family , merged_from: [ "gone" ] } } , { id: "f2" , data: other } , { id: "f3" , data: twin } , { id: "bad" , data: { children: 1 } } ] , visits: visits } );
  const found = ( text ) => index.search( text ).map( ( each ) => each.id ).join();
  check( "by a child's name" , found( "zoe" ) === "f2" && found( "ben" ) === "f1" );
  check( "by either parent, without accents" , found( "juan testinez" ) === "f1" && found( "olga" ) === "f3" );
  check( "by the start, with a letter wrong, and by who picks up" , found( "pear" ) === "f2" && found( "pearsen" ) === "f2" && found( "grande" ) === "f3,f1" && found( "qqq" ) === "" && found( "" ) === "" , found( "grande" ) );
  check( "every holder of a barcode" , index.byBarcode( "0042" ).length === 2 && index.byBarcode( "42" ).length === 0 );
  check( "a merged family's visit is found" , index.visitsOf( "f1" ).length === 3 && index.ownerOf( "gone" ) === "f1" && index.visit( "v4" ) === null );
  check( "a record that is not one is counted" , index.broken === 1 );
  check( "who is here now" , index.here( TODAY ).length === 2 && index.here( TODAY , "CDFG" )[ 0 ].children.length === 2 && index.codeTaken( TODAY , "CDFG" ) && !index.codeTaken( "2026-06-21" , "CDFG" ) );
  check( "the days" , same( index.days() , [ { day: TODAY , families: 1 , children: 3 } , { day: "2026-06-21" , families: 1 , children: 1 } ] ) , index.days() );
  const groups = index.duplicates();
  check( "one family twice" , groups.length === 1 && groups[ 0 ].map( ( each ) => each.family.id ).sort().join() === "f1,f3" && groups[ 0 ][ 0 ].reasons.includes( "name" ) && groups[ 0 ][ 0 ].reasons.includes( "child" ) , groups.map( ( group ) => group.map( ( each ) => [ each.family.id , each.reasons ] ) ) );

  // ---- settings ----
  const values = CheckinSettings.values( new Map( [ [ "pickup.mode" , "nonsense" ] , [ "printer.page_width" , 3 ] ] ) );
  check( "the defaults" , values[ "pickup.mode" ] === "off" && values[ "printer.page_width" ] === 3 && values[ "printer.page_height" ] === 4 && values[ "printer.rotation" ] === "90" && values[ "printer.printer_name" ] === "" && values[ "tag.logo" ].startsWith( "data:image/png;base64," ) && CheckinSettings.read( "tag.logo" , values[ "tag.logo" ] ) === values[ "tag.logo" ] );
  check( "a setting is checked" , refused( () => CheckinSettings.read( "printer.page_width" , "0.2" ) ) === "checkin_setting_float" && refused( () => CheckinSettings.read( "pickup.mode" , "maybe" ) ) === "checkin_setting_choice" && refused( () => CheckinSettings.read( "tag.logo" , "https://example.org/a.png" ) ) === "checkin_setting_picture" && refused( () => CheckinSettings.read( "time_zone" , "+05:00" ) ) === "checkin_setting_time_zone" && refused( () => CheckinSettings.read( "nothing" , 1 ) ) === "checkin_setting_unknown" );
  check( "the default look" , JSON.stringify( CheckinLook.of( values ) ) === JSON.stringify( CheckinLook.DEFAULT ) );
  check( "a look is checked" , refused( () => CheckinSettings.read( "qr.color" , "#ffe14d" ) ) === "checkin_setting_color" && refused( () => CheckinSettings.read( "qr.color" , "red" ) ) === "checkin_setting_color" && refused( () => CheckinSettings.read( "qr.dots" , "stars" ) ) === "checkin_setting_choice" && CheckinSettings.read( "qr.color" , "#1d4ed8" ) === "#1d4ed8" );
  const odd = CheckinLook.read( { center: "none" , color: "#ffffff" , dots: 3 , picture: "https://example.org/a.png" , corners: "square" , more: "x" } );
  check( "a look from elsewhere" , JSON.stringify( odd ) === JSON.stringify( { ...CheckinLook.DEFAULT , center: "none" , corners: "square" } ) && CheckinLook.read( null ).center === "icon" && CheckinLook.read( { center: "cross" } ).center === "icon" , odd );
  for ( let count = 21; count <= 177; count += 4 ) for ( const aspect of [ 0.05 , 0.2 , 0.375 , 98 / 107 , 1 , 2 , 5 , 20 ] ) for ( const level of [ "M" , "Q" ] ) {
    const [ across , down ] = CheckinLook.hole( count , aspect , level );
    check( "the hole for the picture" , across > 0 && across % 2 === 1 && down % 2 === 1 && across <= count - 14 && down <= count - 14 && across * down <= 0.4 * CheckinLook.LOSS[ level ] * count * count && CheckinLook.lost( count , level , across , down ) <= 0.8 , [ count , aspect , level , across , down ] );
  }
  // The blocks are the ones that vendor/qrcode.js makes: [ how many , codewords , of them data ] , ...
  const source = fs.readFileSync( path.join( __dirname , ".." , "static" , "vendor" , "qrcode.js" ) , "utf8" );
  const table = source.slice( source.indexOf( "RS_BLOCK_TABLE = [" ) );
  const rows = [ ...table.slice( 0 , table.indexOf( "];" ) ).matchAll( /^\s*\[([\d, ]+)\]/gm ) ].map( ( [ , row ] ) => row.split( "," ).map( Number ) );
  check( "the versions" , rows.length === 160 , rows.length );
  for ( let version = 1; version <= 40; version += 1 ) for ( const [ level , at ] of [ [ "M" , 1 ] , [ "Q" , 2 ] ] ) {
    const row = rows[ ( version - 1 ) * 4 + at ];
    let blocks = 0 , total = 0;
    for ( let each = 0; each < row.length; each += 3 ) { blocks += row[ each ]; total += row[ each ] * row[ each + 1 ]; }
    check( "the blocks" , CheckinLook.BLOCKS[ level ][ version - 1 ] === blocks && CheckinLook.CORRECTION[ level ][ version - 1 ] === row[ 1 ] - row[ 2 ] && CheckinLook.codewords( version * 4 + 17 ).total === total , [ version , level ] );
  }
  check( "only a printer and a name are a computer's own" , CheckinSettings.fields.filter( ( field ) => field.computer ).every( ( field ) => /^(printer|station)\./.test( field.path ) ) && CheckinSettings.ofId( "pickup-mode" ).path === "pickup.mode" && CheckinSettings.ofId( "station-name" ) === null );

  // ---- spreadsheets ----
  const [ families , children , pickup ] = CheckinExport.families( index , TODAY );
  check( "the families" , families.rows.length === 4 && children.rows.length === 6 && pickup.rows.length === 3 && families.rows.every( ( row ) => row.length === families.rows[ 0 ].length ) , [ families.rows.length , children.rows.length , pickup.rows.length ] );
  const history = CheckinExport.history( index , index.days() , NOW );
  check( "the history" , history.length === 3 && same( history[ 0 ].rows.at( -1 ) , [ "GRAND TOTAL" , 2 , 4 ] ) && history[ 1 ].rows[ 1 ][ 2 ] === "Ana Testínez, Ben" , history.map( ( sheet ) => sheet.rows ) );
  check( "a formula stays text" , CheckinExport.cellXML( "A1" , "=1+1" , "" ).includes( "inlineStr" ) && CheckinExport.cellXML( "A1" , "<&\"" , "" ).includes( "&lt;&amp;" ) );
  check( "folded text" , CheckinText.fold( "ÉÑ" ) === "en" );

  if ( failed ) throw new Error( failed + " of " + ( failed + passed ) + " failed" );
  console.log( "ok: " + passed + " checks" );
}

main().then( () => process.exit( 0 ) , ( error ) => { console.error( error.stack ); process.exit( 1 ); } );
