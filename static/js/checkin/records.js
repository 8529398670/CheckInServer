// What a record looks like once opened, and what happens when two
// computers changed the same one.
//
// A record is { v: 1 , at , data }: at is when it was last edited, by the
// server's clock, which is how "the later edit wins" is decided. Code that
// finds a newer v than it knows shows the record but never writes it.

// The server's time, as far as this computer knows it. Computer clocks drift, and
// one an hour fast would otherwise win every conflict.
const CheckinClock = {
  storageKey: "checkin-clock",
  // Milliseconds to add to this computer's clock.
  offset: null,

  now() {
    if ( this.offset === null ) {
      try { this.offset = Number( window.localStorage.getItem( this.storageKey ) ) || 0; } catch ( error ) { this.offset = 0; }
    }
    return Date.now() + this.offset;
  },

  // A reply's Date header, and when its request started and ended. The header
  // has whole seconds, so a small difference says nothing.
  heard( date , began , ended ) {
    const server = Date.parse( date || "" );
    if ( isNaN( server ) || ended < began || ended - began > 5000 ) return;
    const offset = Math.round( server + 500 - ( began + ended ) / 2 );
    this.now();
    if ( Math.abs( offset - this.offset ) < 2000 ) return;
    this.offset = offset;
    try { window.localStorage.setItem( this.storageKey , String( offset ) ); } catch ( error ) { /* kept for this page */ }
  },
};

const CheckinRecords = {
  VERSION: 1,

  wrap( data ) {
    return { v: this.VERSION , at: CheckinClock.now() , data: data };
  },

  // Whether this code may write over value.
  known( value ) {
    return value === null || value.v === this.VERSION;
  },

  fail( code ) {
    return Object.assign( new Error( code ) , { code: code } );
  },

  // DocsSync's merge: fields by themselves where only one side changed them,
  // the later edit where both did. A record deleted elsewhere stays deleted.
  // A setting is one value, so the later edit wins whole.
  merge( edit ) {
    const { mine , theirs } = edit;
    for ( const side of [ mine , theirs ] ) if ( !this.known( side ) ) throw this.fail( "checkin_newer" );
    const data = ( value ) => ( value === null ? null : value.data );
    if ( mine === null || theirs === null ) return DocsSync.mergeFields( edit );
    const theirs_later = theirs.at > mine.at;
    const later = theirs_later ? theirs : mine;
    let merged;
    if ( edit.collection === "settings" ) {
      const base = data( edit.base );
      if ( DocsSync.same( base , mine.data ) ) return theirs;
      if ( !DocsSync.same( base , theirs.data ) && !DocsSync.same( mine.data , theirs.data ) ) edit.clashes.push( "" );
      else if ( DocsSync.same( base , theirs.data ) ) return mine;
      merged = later.data;
    } else {
      // mergeFields keeps "mine" where both changed a field.
      merged = DocsSync.mergeFields( {
        base: data( edit.base ),
        mine: later.data,
        theirs: ( theirs_later ? mine : theirs ).data,
        clashes: edit.clashes,
      } );
    }
    if ( DocsSync.same( merged , theirs.data ) ) return theirs;
    return { ...later , data: merged };
  },

  // An item of a list is found by its id, as DocsSync.mergeFields names it.
  at( data , path ) {
    return path.split( "." ).reduce( ( value , name ) => {
      if ( Array.isArray( value ) ) return value.find( ( item ) => item && item.id === name );
      return value === null || value === undefined ? undefined : value[ name ];
    } , data );
  },

  // What a merge with clashes kept and dropped, for the Sync screen.
  dropped( edit , result ) {
    const fields = edit.clashes.map( ( path ) => {
      const read = ( value ) => ( value === null ? null : path === "" ? value.data : this.at( value.data , path ) );
      const kept = read( result );
      const mine = read( edit.mine );
      return { path: path , kept: kept , dropped: DocsSync.same( kept , mine ) ? read( edit.theirs ) : mine };
    } );
    const at = ( value ) => ( value === null ? 0 : value.at );
    return {
      // The same merge run again after a crash is the same note.
      key: [ edit.collection , edit.id , at( edit.mine ) , at( edit.theirs ) ].join( "\n" ),
      collection: edit.collection,
      id: edit.id,
      deleted: result === null,
      at: CheckinClock.now(),
      fields: fields,
    };
  },
};

// The dropped values, on this computer only and sealed like the records.
class CheckinNotes {
  // name: the offline copy's. key: the app's collection key.
  constructor( name , key , store ) {
    this.name = "notes:" + name;
    this.key = key;
    this.store = store || new VaultStore();
  }

  sealingId() {
    return "conflict-notes";
  }

  // One sealed list: there are few, and they are always read together.
  async change( fn ) {
    // Sealing is quick and synchronous, so it fits inside the transaction.
    const kept = await this.store.update( this.name , ( body ) => {
      const before = body ? JSON.parse( DocsCrypto.openCollection( this.key , this.sealingId() , body ) ) : [];
      const after = fn( before );
      return after === undefined ? undefined : DocsCrypto.sealCollection( this.key , this.sealingId() , JSON.stringify( after ) );
    } );
    return kept ? JSON.parse( DocsCrypto.openCollection( this.key , this.sealingId() , kept ) ) : [];
  }

  list() {
    return this.change( () => undefined );
  }

  add( note ) {
    return this.change( ( notes ) => notes.filter( ( other ) => other.key !== note.key ).concat( note ).slice( -200 ) );
  }

  remove( key ) {
    return this.change( ( notes ) => notes.filter( ( note ) => note.key !== key ) );
  }

  async wipe() {
    await this.store.update( this.name , () => null );
  }
}
