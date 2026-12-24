// Everything that can be taken out of the app as a file: the spreadsheets,
// and for admins the full copy, which import_page.js brings back.
const CheckinExportPage = CheckinScreens.add( {
  view: "export",

  init() {
    const { download } = CheckinScreens;
    Dom.onPress( Dom.get( "export-families" ) , () => download( CheckinScreens.desk.exportFamilies() ) );
    Dom.onPress( Dom.get( "export-check-ins" ) , () => download( CheckinScreens.desk.exportHistory() ) );
    Dom.onPress( Dom.get( "export-barcodes" ) , () => download( CheckinScreens.desk.exportBarcodes() ) );
    Dom.onPress( Dom.get( "export-copy" ) , () => this.copy() );
  },

  open() { this.refresh(); },
  clear() {},

  refresh() {
    Dom.show( Dom.get( "export-copy-card" ) , CheckinScreens.admin );
    const calendar = CheckinScreens.values.ical_url;
    Dom.show( Dom.get( "export-calendar-card" ) , calendar !== "" );
    Dom.get( "export-calendar" ).href = calendar || "#";
  },

  async copy() {
    try {
      const { name , bytes , counts , broken } = await CheckinScreens.desk.exportCopy();
      CheckinScreens.download( { name: name , bytes: bytes , type: "application/json" } );
      if ( broken ) App.showError( CheckinScreens.text( "copy_broken" , { count: broken } ) );
      else Dom.toast( CheckinScreens.text( "copy_made" , { families: counts.families , visits: counts.visits } ) , "ok" );
    } catch ( error ) {
      App.showError( Dom.worded( error ) );
    }
  },
} );
