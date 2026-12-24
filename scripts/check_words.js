// Compares the words the pages ask for with config/language.yaml: a missing key
// hides its element, so nobody would see that it is gone.
//
//	node scripts/check_words.js
"use strict";
const fs = require( "fs" );
const path = require( "path" );

const root = path.join( __dirname , ".." );
const have = new Set();
let section = "";
fs.readFileSync( path.join( root , "config/language.yaml" ) , "utf8" ).split( "\n" ).forEach( ( line ) => {
	const top = /^([a-z_]+):/.exec( line ) , key = /^  ([A-Za-z0-9_]+):/.exec( line );
	if ( top ) section = top[ 1 ];
	if ( !key ) return;
	const name = section + "." + key[ 1 ];
	if ( have.has( name ) ) console.log( "twice: " + name );
	have.add( name );
} );

const files = [];
const walk = ( dir ) => fs.readdirSync( dir , { withFileTypes: true } ).forEach( ( entry ) => {
	const full = path.join( dir , entry.name );
	if ( entry.isDirectory() ) {
		if ( entry.name !== "vendor" ) walk( full );
	} else if ( /\.(js|html)$/.test( entry.name ) ) files.push( full );
} );
walk( path.join( root , "static" ) );
walk( path.join( root , "site/www" ) );

// Not keys: the examples in comments, a settings path, a list's name, an element's
// id, and the start of a key.
const NOT = new Set( [ "account.name_placeholder" , "some.key" , "shortcuts.new_card" , "site.public_url" , "checkin.pickup" , "site.notice" , "checkin.import_import__one" ] );
const wanted = new Map();
const starts = new Set();
let everything = "";
files.forEach( ( file ) => {
	const text = fs.readFileSync( file , "utf8" );
	const name = path.relative( root , file );
	everything += text;
	// The helpers of a file, and the start of the keys they are given.
	const own = name.startsWith( "site" ) ? "site." : name.endsWith( "import_page.js" ) ? "checkin.import_" : "checkin.";
	const want = ( key ) => { if ( !key.endsWith( "_" ) && !NOT.has( key ) && !wanted.has( key ) ) wanted.set( key , name ); };
	for ( const [ , list ] of text.matchAll( /data-i18n(?:-attr)?="([^"]+)"/g ) ) list.split( "," ).forEach( ( each ) => want( each.split( ":" ).pop().trim() ) );
	for ( const [ , key ] of text.matchAll( /"([a-z_]+\.[a-z][a-z0-9_]+)"/g ) ) if ( [ ...have ].some( ( each ) => each.startsWith( key.split( "." )[ 0 ] + "." ) ) ) want( key );
	for ( const [ , start ] of text.matchAll( /"([a-z_]+(?:\.[a-z0-9_]+)?_)" \+/g ) ) starts.add( start );
	if ( !/js\/checkin\/|site\/www/.test( file ) ) return;
	// CheckinScreens.text( "key" ), count( "key" ) and the like, in the checkin section.
	for ( const [ , call ] of text.matchAll( /\b(?:text|word)\(([^;]*?)\)/g ) ) for ( const [ , key ] of call.matchAll( /"([a-z][a-z0-9_]{2,})"/g ) ) want( own + key );
	for ( const [ , key ] of text.matchAll( /\bcount\( "([a-z_]+)"/g ) ) [ key , key + "_one" ].forEach( ( each ) => want( own + each ) );
} );

const missing = [ ...wanted ].filter( ( [ key ] ) => !have.has( key ) );
missing.forEach( ( [ key , file ] ) => console.log( "missing: " + key + "  (" + file + ")" ) );
const unused = [ ...have ].filter( ( key ) => {
	const short = key.split( "." )[ 1 ];
	if ( wanted.has( key ) || !/^(checkin|site|errors)\./.test( key ) ) return false;
	if ( new RegExp( "\\b" + short.replace( /_one$/ , "" ) + "\\b" ).test( everything ) ) return false;
	return ![ ...starts ].some( ( start ) => key.startsWith( start ) || short.startsWith( start ) );
} );
if ( process.argv.includes( "--unused" ) ) unused.forEach( ( key ) => console.log( "unused: " + key ) );
console.log( missing.length + " missing, " + unused.length + " unused" );
process.exitCode = missing.length ? 1 : 0;
