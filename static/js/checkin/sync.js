// The unlocked app: the offline copy (DocsSync) and its way to the server.
//
// E2EEDB's browser client (docs_*.js) talks to this app's own server
// (server/routes/checkin.go), under /api/checkin. Changes by others arrive as
// nudges on the app's live updates (changes.js), not on a stream of their own.

class CheckinApi extends DocsApi {
  // key: which encryption key this page holds (CheckinKeys.idOf). The server
  // refuses any other.
  // before(): called ahead of a request when there is no csrf token yet, as
  // after a start without the server. onSignedOut(): the session is over.
  constructor( { key , before , onSignedOut , send } ) {
    super( {
      headers: { "X-Checkin-Key": key },
      body: () => ( { csrf_token: Api.csrfToken } ),
      fetch: ( url , options ) => this.toCheckin( url , options ),
      retries: 1,
    } );
    this.before = before || ( async () => {} );
    this.onSignedOut = onSignedOut || ( () => {} );
    this.send = send || ( ( url , options ) => fetch( url , options ) );
  }

  async toCheckin( url , options ) {
    const began = Date.now();
    const response = await this.send( "/api/checkin" + url.slice( "/api".length ) , options );
    CheckinClock.heard( response.headers.get( "Date" ) , began , Date.now() );
    if ( typeof Fresh !== "undefined" ) Fresh.heard( response.headers.get( "X-App-Version" ) );
    if ( response.status === 401 ) this.onSignedOut();
    // Cloudflare's own pages for a server it cannot reach: as good as offline.
    if ( response.status >= 520 ) throw new Error( "unreachable" );
    return response;
  }

  async once( method , path , body ) {
    await this.before();
    return super.once( method , path , body );
  }

  // Ends when the app's stream drops, so DocsSync knows it is not live.
  stream( heard , stop ) {
    return new Promise( ( resolve ) => {
      const done = () => { end(); resolve(); };
      const end = Changes.watch( "checkin" , { refresh: () => heard( {} ) , lost: done } );
      stop.addEventListener( "abort" , done );
    } );
  }
}

class CheckinStore {
  // token: from the vault. api: a CheckinApi. stores: { sync , notes } for tests.
  constructor( token , api , stores = {} ) {
    const scope = DocsCrypto.parseToken( token );
    if ( !CheckinStore.usable( scope ) ) throw CheckinRecords.fail( "checkin_bad_key" );
    this.name = CheckinStore.nameOf( scope );
    this.client = new DocsClient( { api: api } );
    this.client.scope = scope;
    this.client.holdScope();
    this.notes = new CheckinNotes( this.name , scope.key , stores.notes );
    this.kept = stores.notes || new VaultStore();
    this.sync = new DocsSync( {
      client: this.client,
      name: this.name,
      store: stores.sync,
      merge: ( edit ) => this.merge( edit ),
    } );
  }

  static usable( scope ) {
    return Boolean( scope ) && scope.key.collection === "checkin" && DocsCrypto.canWrite( scope.key );
  }

  // The offline copy is found again by the key it is sealed with.
  static nameOf( scope ) {
    return "checkin-" + DocsCrypto.b64( scope.key.id );
  }

  // The encryption key in text, written as CheckinKeys.make does, or "".
  static keyIn( text ) {
    const scope = DocsCrypto.parseToken( text );
    return CheckinStore.usable( scope ) ? DocsCrypto.makeToken( "checkin" , scope.key ) : "";
  }

  // The note is saved before the merge is, so a dropped value is never lost.
  async merge( edit ) {
    const result = CheckinRecords.merge( edit );
    if ( edit.clashes.length ) await this.notes.add( CheckinRecords.dropped( edit , result ) );
    return result;
  }

  // Merges what was changed both here and in the hosted app, as for two edits
  // that met on one server. One that changed again meanwhile stays held.
  async mergeHeld() {
    const { held } = await this.client.api.get( "/api/held" );
    for ( const row of held ) {
      const read = ( body ) => ( body ? this.sync.valueOf( row.collection , row.id , body ) : null );
      const edit = { collection: row.collection , id: row.id , base: await read( row.base ) , mine: await read( row.mine ) , theirs: await read( row.theirs ) , clashes: [] };
      const merged = await this.merge( edit );
      const body = merged === null ? {} : { body: await this.sync.sealed( row.collection , row.id , merged ) };
      try {
        await this.client.api.post( "/api/held" , { collection: row.collection , id: row.id , version: row.version , theirs_version: row.theirs_version , ...body } );
      } catch ( error ) {
        if ( error.status !== 409 ) throw error;
      }
    }
  }

  // What families sent through their private links, sealed as it came:
  // [ { id , edit } ]. Kept for check-ins without the server.
  async heldEdits() { return await this.kept.get( "links:" + this.name ) || []; }
  holdEdits( rows ) { return this.kept.update( "links:" + this.name , () => ( rows.length ? rows : null ) ); }

  start() { return this.sync.start(); }
  close() { return this.sync.close(); }

  async list( collection ) {
    const rows = await this.sync.list( collection );
    // One that does not open, or is not a record, is left out and counted.
    const good = rows.filter( ( row ) => row.value && row.value.data );
    return { records: good.map( ( row ) => ( { id: row.id , data: row.value.data , at: row.value.at , pending: row.pending , readable: CheckinRecords.known( row.value ) } ) ) , broken: rows.length - good.length };
  }

  async create( collection , data , id ) {
    const at = id || DocsCrypto.newId();
    await this.sync.put( collection , at , CheckinRecords.wrap( data ) );
    return at;
  }

  // Runs change( data ) on a record as it is now and saves what it answers.
  // A record that is gone stays gone.
  async edit( collection , id , change ) {
    await this.sync.update( collection , id , ( now ) => {
      if ( now === null ) throw CheckinRecords.fail( "checkin_gone" );
      if ( !CheckinRecords.known( now ) ) throw CheckinRecords.fail( "checkin_newer" );
      const data = change( now.data );
      return data === undefined || DocsSync.same( data , now.data ) ? undefined : { ...now , ...CheckinRecords.wrap( data ) };
    } );
  }

  // edit, for a record that may not be there yet: change( null ) then.
  async change( collection , id , change ) {
    await this.sync.update( collection , id , ( now ) => {
      if ( !CheckinRecords.known( now ) ) throw CheckinRecords.fail( "checkin_newer" );
      const before = now === null ? null : now.data;
      const data = change( before );
      return DocsSync.same( data , before ) ? undefined : { ...now , ...CheckinRecords.wrap( data ) };
    } );
  }

  // change, for an import and its undo: change answers undefined to leave the
  // record alone, and null to delete it. Answers { before , after } of what was
  // saved, null for no record, or null when nothing was.
  async swap( collection , id , change ) {
    let done = null;
    await this.sync.update( collection , id , ( now ) => {
      if ( !CheckinRecords.known( now ) ) throw CheckinRecords.fail( "checkin_newer" );
      const before = now === null ? null : now.data;
      const after = change( before );
      done = after === undefined || DocsSync.same( after , before ) ? null : { before: before , after: after };
      if ( !done ) return undefined;
      return after === null ? null : { ...now , ...CheckinRecords.wrap( after ) };
    } );
    return done;
  }

  remove( collection , id ) {
    return this.sync.delete( collection , id );
  }

  // Changes several records at once on the server, or none of them. It needs
  // the server: an offline queue could end up half sent. refs: [ { collection ,
  // id } ]. work( data ) gets what they hold now, in that order, and answers
  // what they become, null to delete one.
  async together( refs , work ) {
    await this.sync.sync();
    const { state } = await this.sync.status();
    if ( state !== "idle" && state !== "syncing" ) throw CheckinRecords.fail( "checkin_needs_server" );
    const key = ( ref ) => DocsSync.key( ref.collection , ref.id );
    const held = await this.sync.store.change( async ( tx ) => {
      const rows = [];
      for ( const ref of refs ) rows.push( { row: await tx.get( "docs" , key( ref ) ) , waiting: await tx.waiting( key( ref ) ) } );
      return { feed: ( await tx.get( "meta" , "at" ) ).feed , rows: rows };
    } );
    const values = [];
    for ( const [ at , { row , waiting } ] of held.rows.entries() ) {
      if ( waiting.length ) throw CheckinRecords.fail( "checkin_still_waiting" );
      if ( !row ) throw CheckinRecords.fail( "checkin_gone" );
      const value = await this.sync.valueOf( refs[ at ].collection , refs[ at ].id , row.body );
      if ( !CheckinRecords.known( value ) ) throw CheckinRecords.fail( "checkin_newer" );
      values.push( value );
    }
    const ops = [];
    for ( const [ at , data ] of work( values.map( ( value ) => value.data ) ).entries() ) {
      const op = { op: data === null ? "delete" : "set" , ...refs[ at ] , if_version: held.rows[ at ].row.version };
      if ( data !== null ) op.body = await this.sync.sealed( op.collection , op.id , { ...values[ at ] , ...CheckinRecords.wrap( data ) } );
      ops.push( op );
    }
    try {
      await this.client.api.batch( { atomic: true , if_feed: held.feed , ops: ops } );
    } catch ( error ) {
      const refused = ( ( error.payload && error.payload.results ) || [] ).find( ( result ) => result.error && result.error !== "not_applied" );
      if ( refused ) throw CheckinRecords.fail( [ "version_conflict" , "no such document" ].includes( refused.error ) ? "checkin_changed" : refused.error );
      throw error.status === 0 ? CheckinRecords.fail( "checkin_needs_server" ) : error;
    } finally {
      await this.sync.sync();
    }
  }

  async wipe() {
    await this.notes.wipe();
    await this.holdEdits( [] );
    await this.sync.wipe();
  }

  // Counts what is waiting in an offline copy, or deletes it, without its key:
  // for a checkin that is locked or whose key was erased.
  static async waitingIn( name ) {
    const database = new SyncDatabase( "e2eedb-sync-" + name );
    await database.open();
    try {
      return ( await database.change( ( tx ) => tx.all( "outbox" ) ) ).length;
    } finally {
      database.close();
    }
  }

  static async wipeCopy( name ) {
    const database = new SyncDatabase( "e2eedb-sync-" + name );
    await database.open();
    await database.change( async ( tx ) => { for ( const store of [ "docs" , "files" , "meta" , "outbox" ] ) await tx.clear( store ); } );
    database.close();
    for ( const each of [ "notes:" , "links:" ] ) await new VaultStore().update( each + name , () => null );
  }
}
