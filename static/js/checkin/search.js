// Everything the app holds, in memory and unlocked, and what the screens
// ask of it: by name, barcode, family or day, likely duplicates, and the
// lists.
//
// It is built whole from the offline copy whenever something changed, and
// never changed itself, so there is nothing here to fall out of step. A few
// hundred families and a few thousand visits take milliseconds.
//
// A visit of a family that was deleted, or has not arrived yet, is shown
// nowhere.

class CheckinIndex {
  // families and visits: rows as CheckinStore.list gives them, { id , data , at ,
  // pending , readable }. values: CheckinSettings.values().
  constructor( { families = [] , visits = [] , values = CheckinSettings.values( new Map() ) } ) {
    this.values = values;
    this.zone = values.time_zone;
    // Records that do not hold what they should.
    this.broken = 0;
    this.families = new Map();
    this.byCode = new Map();
    // A merged family's old id leads to the one that was kept, so a check-in
    // another computer made meanwhile, offline, is still found.
    this.mergedInto = new Map();
    this.read( families , ( data ) => CheckinRules.family( data ) ).forEach( ( family ) => {
      family.name = CheckinRules.name( family.data );
      family.words = CheckinRules.searchWords( family.data );
      this.families.set( family.id , family );
      new Set( family.data.barcodes ).forEach( ( code ) => this.add( this.byCode , code , family ) );
      ( family.data.merged_from || [] ).forEach( ( id ) => this.mergedInto.set( id , family.id ) );
    } );

    this.visits = new Map();
    this.byFamily = new Map();
    this.byDay = new Map();
    this.read( visits , ( data ) => CheckinRules.visit( data ) ).sort( ( a , b ) => CheckinRules.byTime( a , b ) ).forEach( ( visit ) => {
      const owner = this.ownerOf( visit.data.family_id );
      if ( !owner ) return;
      visit.data.family_id = owner;
      this.visits.set( visit.id , visit );
      this.add( this.byFamily , owner , visit );
      this.add( this.byDay , visit.data.day , visit );
    } );
  }

  read( rows , shape ) {
    const good = [];
    rows.forEach( ( row ) => {
      try { good.push( { ...row , data: shape( row.data ) } ); } catch ( error ) {
        if ( !error.code ) throw error;
        this.broken += 1;
      }
    } );
    return good;
  }

  add( map , key , value ) {
    if ( map.has( key ) ) map.get( key ).push( value );
    else map.set( key , [ value ] );
  }

  // The live family an id stands for, or "".
  ownerOf( id ) {
    const seen = new Set();
    while ( !this.families.has( id ) ) {
      if ( seen.has( id ) || !this.mergedInto.has( id ) ) return "";
      seen.add( id );
      id = this.mergedInto.get( id );
    }
    return id;
  }

  // ---- families -------------------------------------------------------------

  family( id ) {
    return this.families.get( this.ownerOf( id ) ) || null;
  }

  // More than one can hold a barcode, when cards are typed in by hand.
  byBarcode( code ) {
    return ( this.byCode.get( code ) || [] ).slice().sort( ( a , b ) => CheckinText.order( a.id , b.id ) );
  }

  barcodeTaken( code ) { return this.byCode.has( code ); }

  // "pear" finds Pearson while it is being typed, and "pearsen" does with one
  // letter wrong.
  score( typed , word ) {
    if ( typed === word ) return 3;
    if ( word.startsWith( typed ) ) return 2;
    return Array.from( typed ).length >= 3 && CheckinText.distance( typed , word ) <= 1 ? 1 : 0;
  }

  // Families whose names match every typed word, the best first. limit 0: all.
  search( query , limit = 0 ) {
    const typed = CheckinText.words( CheckinText.fold( query ) );
    if ( !typed.length ) return [];
    const found = [];
    this.families.forEach( ( family ) => {
      const scores = typed.map( ( word ) => family.words.reduce( ( best , each ) => Math.max( best , this.score( word , each ) ) , 0 ) );
      if ( scores.every( Boolean ) ) found.push( { family: family , score: scores.reduce( ( sum , each ) => sum + each , 0 ) } );
    } );
    found.sort( ( a , b ) => b.score - a.score || CheckinText.order( a.family.name , b.family.name ) || CheckinText.order( a.family.id , b.family.id ) );
    return found.slice( 0 , limit || undefined ).map( ( each ) => each.family );
  }

  // Families that may be this one over again.
  similar( id ) {
    const target = this.family( id );
    return Array.from( this.families.values() ).filter( ( other ) => other !== target && Object.values( CheckinRules.compare( target.data , other.data , this.values.similarity_threshold ) ).some( Boolean ) );
  }

  // What two records are compared by, in the order it is shown. Only a parent's
  // name or a child with the same birthday makes them one family: neighbors and
  // relatives share the rest. A shared barcode does too when the names are
  // nearly the same, which finds a misspelled second registration.
  static traits( record ) {
    const clean = ( text ) => CheckinText.fold( CheckinText.trim( text ) );
    const parents = CheckinRules.parents( record );
    const good = ( keys ) => Array.from( new Set( keys.filter( Boolean ) ) );
    const { street , zipcode } = record.address;
    return {
      name: good( parents.map( ( each ) => each.first_name && each.last_name && clean( each.first_name ) + "|" + clean( each.last_name ) ) ),
      child: good( record.children.map( ( each ) => each.first_name && each.birth_date && clean( each.first_name ) + "|" + each.birth_date ) ),
      barcode: good( record.barcodes ),
      phone: good( parents.map( ( each ) => CheckinRules.digits( each.phone_number ) ) ),
      email: good( parents.map( ( each ) => clean( each.email_address ) ) ),
      address: good( [ clean( street ) && CheckinText.words( clean( street ) ).join( " " ) + "|" + clean( zipcode ) ] ),
    };
  }

  // Groups of records that look like one family registered more than once,
  // largest first: [ [ { family , reasons } ] ].
  duplicates() {
    const all = Array.from( this.families.values() );
    const traits = new Map( all.map( ( family ) => [ family , CheckinIndex.traits( family.data ) ] ) );
    const group = new Map( all.map( ( family ) => [ family , [ family ] ] ) );
    const join = ( a , b ) => {
      const into = group.get( a ) , from = group.get( b );
      if ( into === from ) return;
      from.forEach( ( family ) => { into.push( family ); group.set( family , into ); } );
    };
    [ "name" , "child" ].forEach( ( trait ) => {
      const first = new Map();
      all.forEach( ( family ) => traits.get( family )[ trait ].forEach( ( key ) => {
        if ( first.has( key ) ) join( first.get( key ) , family );
        else first.set( key , family );
      } ) );
    } );
    this.byCode.forEach( ( holders , code ) => {
      if ( code === "" ) return;
      holders.forEach( ( a , at ) => holders.slice( at + 1 ).forEach( ( b ) => {
        if ( CheckinRules.namesAlike( a.data , b.data , this.values.similarity_threshold ) ) join( a , b );
      } ) );
    } );
    const byName = ( a , b ) => CheckinText.order( a.family.name , b.family.name ) || CheckinText.order( a.family.id , b.family.id );
    return Array.from( new Set( group.values() ) ).filter( ( members ) => members.length > 1 ).map( ( members ) => {
      const shared = ( family , trait ) => traits.get( family )[ trait ].some( ( key ) => members.some( ( other ) => other !== family && traits.get( other )[ trait ].includes( key ) ) );
      return members.map( ( family ) => ( { family: family , reasons: Object.keys( traits.get( family ) ).filter( ( trait ) => shared( family , trait ) ) } ) ).sort( byName );
    } ).sort( ( a , b ) => b.length - a.length || byName( a[ 0 ] , b[ 0 ] ) );
  }

  // Every barcode of every family, the newest first and those without a date
  // last.
  barcodeRows() {
    const rows = [];
    this.families.forEach( ( family ) => {
      const { barcodes , barcode_assigned = {} , created_at } = family.data;
      barcodes.forEach( ( code ) => rows.push( { barcode: code , family_id: family.id , name: family.name , assigned_at: barcode_assigned[ code ] || created_at , owners: this.byCode.get( code ).length } ) );
    } );
    const at = ( row ) => ( row.assigned_at ? Date.parse( row.assigned_at ) : -Infinity );
    return rows.sort( ( a , b ) => ( at( a ) === at( b ) ? 0 : at( b ) - at( a ) ) || CheckinText.order( a.barcode , b.barcode ) || CheckinText.order( a.family_id , b.family_id ) );
  }

  // ---- visits ---------------------------------------------------------------

  // A family's whole history, oldest first.
  visitsOf( id ) {
    return this.byFamily.get( this.ownerOf( id ) ) || [];
  }

  visit( id ) {
    return this.visits.get( id ) || null;
  }

  // One day's visits, oldest first.
  day( day ) {
    return this.byDay.get( day ) || [];
  }

  days() {
    return CheckinRules.dayTotals( Array.from( this.visits.values() ) );
  }

  // A day's visits with children who were not picked up yet, oldest first:
  // [ { visit , children } ]. code: only those with it.
  here( day , code = "" ) {
    return this.day( day )
      .filter( ( visit ) => !code || visit.data.code === code )
      .map( ( visit ) => ( { visit: visit , children: visit.data.children.filter( ( child ) => !child.out_at ) } ) )
      .filter( ( row ) => row.children.length );
  }

  codeTaken( day , code ) {
    return this.day( day ).some( ( visit ) => visit.data.code === code );
  }

  // Every family that has been here, the latest visit first. limit 0: all.
  recent( limit = 0 ) {
    const rows = Array.from( this.byFamily , ( [ id , history ] ) => ( { family: this.families.get( id ) , last: history[ history.length - 1 ] } ) );
    rows.sort( ( a , b ) => Date.parse( b.last.data.at ) - Date.parse( a.last.data.at ) || CheckinText.order( a.family.id , b.family.id ) );
    return rows.slice( 0 , limit || undefined );
  }

  // ---- for the screens ------------------------------------------------------

  // A time as the screens show it: { date , time }, or null for none.
  moment( at ) {
    return at ? { date: CheckinDays.dateText( at , this.zone ) , time: CheckinDays.timeText( at , this.zone ).slice( 0 , 5 ) } : null;
  }

  visitView( visit ) {
    const { data } = visit;
    return {
      ...data,
      id: visit.id,
      date: CheckinDays.label( data.day ),
      time: this.moment( data.at ).time,
      children: data.children.map( ( each ) => ( { ...each , out_time: each.out_at ? this.moment( each.out_at ).time : "" } ) ),
    };
  }

  // A family's record, with what is worked out from its visits beside it.
  familyView( id ) {
    const family = this.family( id );
    const visits = this.visitsOf( family.id );
    const last = visits[ visits.length - 1 ];
    return {
      id: family.id,
      name: family.name,
      record: family.data,
      registered: this.moment( family.data.created_at ),
      changed: this.moment( family.at ? new Date( family.at ).toISOString() : "" ),
      visits: visits.map( ( visit ) => this.visitView( visit ) ),
      last: last ? this.moment( last.data.at ) : null,
    };
  }

  // One row of a list of families.
  summary( family ) {
    const visits = this.visitsOf( family.id );
    const last = visits[ visits.length - 1 ];
    return {
      id: family.id,
      name: family.name,
      children: CheckinRules.names( family.data.children ),
      barcodes: family.data.barcodes,
      last: last ? this.moment( last.data.at ) : null,
      visits: visits.length,
    };
  }
}
