// The app's browser scripts in Node, without a page, for check_checkin.js
// and check_rules.js. As in E2EEDB's
// scripts/check_docs_sync.js.
const fs = require( "fs" );
const path = require( "path" );
const vm = require( "vm" );

const root = path.join( __dirname , ".." , "static" );

// The scripts with nothing but rules in them, in the order they load.
const RULES = [
  [ "js/checkin/logo.js" , "CheckinLogo" ],
  [ "js/checkin/look.js" , "CheckinLook" ],
  [ "js/checkin/rules.js" , "CheckinDays" , "CheckinText" , "CheckinRules" , "CheckinSettings" ],
  [ "js/checkin/search.js" , "CheckinIndex" ],
  [ "js/checkin/export.js" , "CheckinExport" ],
  [ "js/checkin/tag.js" , "CheckinTag" ],
];

// Runs a script in page and puts what it declares, names, on it.
function runIn( page , file , ...names ) {
  vm.runInContext( fs.readFileSync( path.join( root , file ) , "utf8" ) + names.map( ( name ) => "\nglobalThis." + name + " = " + name + ";" ).join( "" ) , page , { filename: file } );
}

// Only the rules, which need no encryption.
function loadRules() {
  const page = vm.createContext( { crypto: require( "crypto" ).webcrypto , TextEncoder } );
  RULES.forEach( ( each ) => runIn( page , ...each ) );
  return page;
}

async function load( more = {} ) {
  const module_object = { instantiateWasm() { module_object.onAbort( "no WebAssembly" ); return {}; } };
  const page = { libsodium_mod: module_object , crypto: require( "crypto" ).webcrypto , TextDecoder , console , AbortController , Blob , CompressionStream , DecompressionStream , btoa , atob , structuredClone , setTimeout , clearTimeout , setInterval , clearInterval , ...more };
  page.self = page;
  page.window = page;
  vm.createContext( page );
  const Bytes = vm.runInContext( "Uint8Array" , page );
  page.TextEncoder = class { encode( text ) { return new Bytes( Buffer.from( text , "utf8" ) ); } };
  const run = ( ...each ) => runIn( page , ...each );
  // sodium.js takes a window for a browser's; it finds its own way without.
  delete page.window;
  run( "vendor/sodium.js" );
  run( "js/checkin/docs_crypto.js" , "DocsCrypto" );
  run( "js/checkin/docs_client.js" , "DocsClient" );
  run( "js/checkin/docs_api.js" , "DocsApi" );
  run( "js/checkin/docs_sync.js" , "DocsSync" , "SyncMemory" );
  run( "js/checkin/vault.js" , "CheckinVault" , "VaultStore" );
  run( "js/checkin/records.js" , "CheckinClock" , "CheckinRecords" , "CheckinNotes" );
  run( "js/checkin/sync.js" , "CheckinApi" , "CheckinStore" );
  run( "js/checkin/keys.js" , "CheckinKeys" );
  RULES.forEach( ( each ) => run( ...each ) );
  run( "js/checkin/phone_code.js" , "PhoneCode" );
  run( "js/checkin/pass.js" , "CheckinPass" );
  run( "js/checkin/copy.js" , "CheckinCopy" );
  run( "js/checkin/import.js" , "CheckinImport" );
  run( "js/checkin/desk.js" , "CheckinDesk" );
  await page.sodium.ready;
  page.DocsCrypto.sodium = page.sodium;
  return page;
}

module.exports = { load , loadRules };
