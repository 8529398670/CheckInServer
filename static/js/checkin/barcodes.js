// Every barcode of every family, and those more than one family has.
const CheckinBarcodes = CheckinScreens.add( {
  view: "barcodes",

  init() {
    Dom.get( "barcodes-search" ).addEventListener( "input" , () => this.refresh() );
    [ "barcodes-order" , "barcodes-shared" ].forEach( ( id ) => Dom.get( id ).addEventListener( "change" , () => this.refresh() ) );
  },

  open() { this.refresh(); },

  clear() {
    Dom.get( "barcodes-search" ).value = "";
    [ "barcodes-totals" , "barcodes-list" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
  },

  refresh() {
    const all = CheckinScreens.desk.barcodes();
    const shared = new Set( all.filter( ( row ) => row.owners > 1 ).map( ( row ) => row.barcode ) ).size;
    Dom.swap( Dom.get( "barcodes-totals" ),
      CheckinScreens.stat( all.length , CheckinScreens.text( "total_barcodes" ) ),
      CheckinScreens.stat( new Set( all.map( ( row ) => row.family_id ) ).size , CheckinScreens.text( "total_families" ) ),
      CheckinScreens.stat( shared , CheckinScreens.text( "total_shared" ) , shared ? "warn" : "" ) );
    const only = Dom.get( "barcodes-shared" ).checked;
    const typed = CheckinText.fold( CheckinScreens.desk.barcodeIn( Dom.get( "barcodes-search" ).value ) );
    const rows = all.filter( ( row ) => ( !only || row.owners > 1 ) && ( !typed || CheckinText.fold( row.barcode ).includes( typed ) || CheckinText.fold( row.name ).includes( typed ) ) );
    const barcode = ( a , b ) => a.barcode.localeCompare( b.barcode ) , name = ( a , b ) => a.name.localeCompare( b.name );
    const order = Dom.get( "barcodes-order" ).value;
    // They come newest first, those without a date last.
    if ( order === "oldest" ) rows.sort( ( a , b ) => ( Date.parse( a.assigned_at ) || Infinity ) - ( Date.parse( b.assigned_at ) || Infinity ) || barcode( a , b ) );
    if ( order === "barcode" ) rows.sort( ( a , b ) => barcode( a , b ) || name( a , b ) );
    if ( order === "name" ) rows.sort( ( a , b ) => name( a , b ) || barcode( a , b ) );
    // The families of one barcode together, to compare.
    if ( only ) rows.sort( barcode );
    Dom.swap( Dom.get( "barcodes-list" ) , ...( rows.length ? rows.map( ( row ) => this.row( row ) ) : [ CheckinScreens.empty( CheckinScreens.text( all.length ? "barcodes_no_match" : "barcodes_none" ) ) ] ) );
  },

  row( { barcode , name , family_id , assigned_at , owners } ) {
    const date = assigned_at ? new Date( assigned_at ).toLocaleDateString( undefined , { year: "numeric" , month: "short" , day: "numeric" , timeZone: CheckinScreens.desk.index.zone } ) : "";
    return Dom.el( "div" , { class: "list-group-item checkin-pick" + ( owners > 1 ? " checkin-shared" : "" ) , children: [
      Dom.el( "div" , { class: "checkin-family" , children: [
        Dom.el( "div" , { class: "checkin-code" , text: barcode } ),
        Dom.el( "div" , { class: "text-break" , text: name } ),
      ] } ),
      Dom.el( "div" , { class: "d-flex flex-wrap align-items-center gap-2" , children: [
        ...( owners > 1 ? [ CheckinScreens.pill( CheckinScreens.text( "shared_by" , { count: owners } ) , "warn" ) ] : [] ),
        Dom.el( "span" , { class: "small" , text: date || CheckinScreens.text( "date_unknown" ) } ),
        CheckinScreens.button( CheckinScreens.text( "edit" ) , () => CheckinScreens.go( "families" , { family: family_id } ) , { class: "btn-sm" , label: CheckinScreens.text( "edit_named" , { name: name } ) } ),
      ] } ),
    ] } );
  },
} );
