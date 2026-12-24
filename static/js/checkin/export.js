// The spreadsheets, made in the browser because the server cannot read what
// goes in them: the families, the check-in history (totals, then a sheet for
// each day) and the list of barcodes.
//
// A sheet is { name , rows , widths , marked }: rows of text and numbers,
// column widths by place, and the places of rows to highlight.

const CheckinExport = {
  TYPE: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  DAY_HEADERS: [ "Name" , "Time" , "Children" , "Number of Children" , "Code" , "Checked Out" , "Station" , "Visit ID" , "Family ID" ],
  TOTAL_HEADERS: [ "Date" , "Check-Ins" , "Children" ],
  BARCODE_HEADERS: [ "Barcode" , "Name" , "Assigned" , "Families With This Barcode" , "Family ID" ],
  // Where in a record each column comes from. kind is how it is written, text
  // when left out; wide is the column's width.
  FAMILY_COLUMNS: [
    { header: "Family ID" , kind: "id" , wide: 25 },
    ...[ [ "Parent 1" , "parent_one" ] , [ "Parent 2" , "parent_two" ] ].flatMap( ( [ title , path ] ) => [
      { header: title + " First Name" , path: path + ".first_name" , wide: 18 },
      { header: title + " Last Name" , path: path + ".last_name" , wide: 18 },
      { header: title + " Phone" , path: path + ".phone_number" , wide: 16 },
      { header: title + " Email" , path: path + ".email_address" , wide: 26 },
    ] ),
    { header: "Street" , path: "address.street" , wide: 24 },
    { header: "City" , path: "address.city" , wide: 14 },
    { header: "State" , path: "address.state" },
    { header: "Zip" , path: "address.zipcode" },
    { header: "Barcodes" , path: "barcodes" , kind: "codes" , wide: 24 },
    { header: "Registered" , path: "created_at" , kind: "time" , wide: 18 },
  ],
  // The people of a family, each on a row of their own.
  PERSON_HEADERS: [ "Family ID" , "Family" ],
  CHILD_COLUMNS: [
    { header: "First Name" , path: "first_name" , wide: 16 },
    { header: "Last Name" , path: "last_name" , wide: 16 },
    { header: "Birth Date" , path: "birth_date" , wide: 12 },
    { header: "Age" , kind: "age" },
    { header: "Sex" , path: "sex" },
    { header: "Notes" , path: "notes" , wide: 40 },
  ],
  PICKUP_COLUMNS: [
    { header: "Name" , path: "name" , wide: 24 },
    { header: "Phone" , path: "phone_number" , wide: 16 },
  ],

  // ---- the families ---------------------------------------------------------

  // today: the day the ages are for.
  families( index , today ) {
    const all = Array.from( index.families.values() ).sort( ( a , b ) => CheckinText.order( CheckinText.fold( a.name ) , CheckinText.fold( b.name ) ) || CheckinText.order( a.id , b.id ) );
    const widths = ( columns ) => columns.map( ( column ) => column.wide || 0 );
    const people = ( name , list , columns ) => ( {
      name: name,
      rows: [ this.PERSON_HEADERS.concat( columns.map( ( column ) => column.header ) ) ].concat( all.flatMap( ( family ) => family.data[ list ].map( ( person ) => [ family.id , family.name ].concat( columns.map( ( column ) => this.cell( column , person , index.zone , today ) ) ) ) ) ),
      widths: [ 25 , 24 ].concat( widths( columns ) ),
    } );
    return [ {
      name: "Families",
      rows: [ this.FAMILY_COLUMNS.map( ( column ) => column.header ) ].concat( all.map( ( family ) => this.FAMILY_COLUMNS.map( ( column ) => ( column.kind === "id" ? family.id : this.cell( column , family.data , index.zone , today ) ) ) ) ),
      widths: widths( this.FAMILY_COLUMNS ),
    } , people( "Children" , "children" , this.CHILD_COLUMNS ) , people( "Pickup" , "pickup" , this.PICKUP_COLUMNS ) ];
  },

  // What a column shows of a record: text or a number, "" for nothing.
  cell( { path , kind } , record , zone , today ) {
    if ( kind === "age" ) {
      const age = CheckinRules.age( record , today );
      return age >= 0 ? age : "";
    }
    const value = path.split( "." ).reduce( ( held , name ) => ( held === undefined || held === null ? undefined : held[ name ] ) , record );
    if ( kind === "codes" ) return value.join( ", " );
    if ( kind === "time" ) return CheckinDays.minuteText( value , zone );
    return value || "";
  },

  // ---- the history ----------------------------------------------------------

  // days: rows of CheckinIndex.days().
  history( index , days , now ) {
    const total = ( title , rows ) => {
      const sum = ( name ) => rows.reduce( ( all , row ) => all + row[ name ] , 0 );
      return [ title , sum( "families" ) , sum( "children" ) ];
    };
    const used = new Set( [ "totals" ] );
    return [ { name: "Totals" , rows: [
      [ "Check-In History" ],
      [ "Generated" , CheckinDays.minuteText( now , index.zone ) ],
      [],
      this.TOTAL_HEADERS,
      ...days.map( ( day ) => total( CheckinDays.label( day.day ) , [ day ] ) ),
      total( "GRAND TOTAL" , days ),
    ] } ].concat( days.map( ( day ) => ( {
      name: this.sheetName( CheckinDays.label( day.day ) , used ),
      rows: this.dayRows( index , day.day ),
    } ) ) );
  },

  // One day's sheet: a row for each check-in.
  dayRows( index , day ) {
    return [ this.DAY_HEADERS ].concat( index.day( day ).map( ( visit ) => this.visitRow( index.visitView( visit ) ) ) );
  },

  visitRow( view ) {
    const out = view.children.filter( ( each ) => each.out_at ).map( ( each ) => each.name + " " + each.out_time + ( each.out_to ? " (" + each.out_to + ")" : "" ) );
    return [ view.name , view.time , view.children.map( ( each ) => each.name ).join( ", " ) , view.children.length , view.code , out.join( ", " ) , view.station , view.id , view.family_id ];
  },

  // ---- the barcodes ---------------------------------------------------------

  barcodes( index , now ) {
    const rows = index.barcodeRows();
    const header = this.BARCODE_HEADERS.concat( "" , "Generated " + CheckinDays.minuteText( now , index.zone ) );
    return [ {
      name: "Barcodes",
      rows: [ header ].concat( rows.map( ( row ) => [ row.barcode , row.name , CheckinDays.minuteText( row.assigned_at , index.zone )  , row.owners , row.family_id ] ) ),
      widths: [ 16 , 30 , 18 , 26 , 38 ],
      // Held by more than one family.
      marked: new Set( rows.flatMap( ( row , at ) => ( row.owners > 1 ? [ at + 1 ] : [] ) ) ),
    } ];
  },

  // Excel takes 31 characters, none of : \ / ? * [ ], each name once whatever
  // its case.
  sheetName( label , used ) {
    const base = label.replace( /[:\\/]/g , "-" ).replace( /[?*]/g , "" ).replaceAll( "[" , "(" ).replaceAll( "]" , ")" ).slice( 0 , 31 ) || "Day";
    let name = base;
    for ( let n = 2; used.has( name.toLowerCase() ); n++ ) {
      const tail = " (" + n + ")";
      name = base.slice( 0 , 31 - tail.length ) + tail;
    }
    used.add( name.toLowerCase() );
    return name;
  },

  // ---- the .xlsx file -------------------------------------------------------

  // The bytes of a workbook: XML files in a zip.
  workbook( sheets ) {
    const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const packages = "http://schemas.openxmlformats.org/package/2006/";
    const kinds = "application/vnd.openxmlformats-officedocument.spreadsheetml.";
    const each = ( make ) => sheets.map( ( sheet , at ) => make( sheet , at + 1 ) ).join( "" );
    const files = {
      "[Content_Types].xml": `<Types xmlns="${packages}content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${kinds}sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${kinds}styles+xml"/>${each( ( _ , n ) => `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="${kinds}worksheet+xml"/>` )}</Types>`,
      "_rels/.rels": `<Relationships xmlns="${packages}relationships"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      "xl/workbook.xml": `<workbook xmlns="${main}" xmlns:r="${office}"><sheets>${each( ( sheet , n ) => `<sheet name="${this.escape( sheet.name )}" sheetId="${n}" r:id="rId${n}"/>` )}</sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${packages}relationships">${each( ( _ , n ) => `<Relationship Id="rId${n}" Type="${office}/worksheet" Target="worksheets/sheet${n}.xml"/>` )}<Relationship Id="rId${sheets.length + 1}" Type="${office}/styles" Target="styles.xml"/></Relationships>`,
      // Style 1 is the highlight. Excel keeps the first two fills for itself.
      "xl/styles.xml": `<styleSheet xmlns="${main}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFDE2B8"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="2" borderId="0" xfId="0" applyFill="1"/></cellXfs></styleSheet>`,
    };
    sheets.forEach( ( sheet , at ) => { files[ "xl/worksheets/sheet" + ( at + 1 ) + ".xml" ] = this.sheetXML( sheet , main ); } );
    return this.zip( Object.entries( files ).map( ( [ name , text ] ) => ( { name: name , bytes: new TextEncoder().encode( head + text ) } ) ) );
  },

  sheetXML( { rows , widths = [] , marked = new Set() } , main ) {
    const columns = widths.map( ( width , at ) => ( width ? `<col min="${at + 1}" max="${at + 1}" width="${width}" customWidth="1"/>` : "" ) ).join( "" );
    const lines = rows.map( ( row , at ) => {
      const style = marked.has( at ) ? ' s="1"' : "";
      return `<row r="${at + 1}">${row.map( ( value , column ) => this.cellXML( this.column( column ) + ( at + 1 ) , value , style ) ).join( "" )}</row>`;
    } ).join( "" );
    return `<worksheet xmlns="${main}">${columns ? `<cols>${columns}</cols>` : ""}<sheetData>${lines}</sheetData></worksheet>`;
  },

  // Text stays text: a barcode keeps its leading zero, and a name that starts
  // with "=" is no formula.
  cellXML( place , value , style ) {
    if ( typeof value === "number" ) return `<c r="${place}"${style}><v>${value}</v></c>`;
    if ( value === "" ) return style ? `<c r="${place}"${style}/>` : "";
    return `<c r="${place}"${style} t="inlineStr"><is><t xml:space="preserve">${this.escape( value )}</t></is></c>`;
  },

  // 0 is A, 25 Z, 26 AA.
  column( at ) {
    return ( at >= 26 ? this.column( Math.floor( at / 26 ) - 1 ) : "" ) + String.fromCharCode( 65 + at % 26 );
  },

  escape( text ) {
    const names = { "&": "&amp;" , "<": "&lt;" , ">": "&gt;" , '"': "&quot;" };
    // XML has no way to write most control characters.
    return text.toWellFormed().replace( /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g , "" ).replace( /[&<>"]/g , ( each ) => names[ each ] );
  },

  crc( bytes ) {
    if ( !this.table ) {
      this.table = Uint32Array.from( { length: 256 } , ( _ , at ) => {
        let value = at;
        for ( let bit = 0; bit < 8; bit++ ) value = value & 1 ? 0xEDB88320 ^ ( value >>> 1 ) : value >>> 1;
        return value;
      } );
    }
    let sum = 0xFFFFFFFF;
    for ( const byte of bytes ) sum = this.table[ ( sum ^ byte ) & 0xFF ] ^ ( sum >>> 8 );
    return ( sum ^ 0xFFFFFFFF ) >>> 0;
  },

  // Files in a zip, as they are. files: [ { name , bytes } ], plain names.
  zip( files ) {
    const parts = [] , entries = [];
    let at = 0;
    // sizes: how many bytes each number takes.
    const record = ( numbers , sizes ) => {
      const view = new DataView( new ArrayBuffer( sizes.reduce( ( sum , size ) => sum + size , 0 ) ) );
      let place = 0;
      numbers.forEach( ( number , n ) => {
        if ( sizes[ n ] === 4 ) view.setUint32( place , number , true );
        else view.setUint16( place , number , true );
        place += sizes[ n ];
      } );
      return new Uint8Array( view.buffer );
    };
    // 1 January 1980, the first day a zip knows: the file says when it was made.
    const date = 33;
    files.forEach( ( { name , bytes } ) => {
      const title = new TextEncoder().encode( name ) , sum = this.crc( bytes );
      const header = record( [ 0x04034B50 , 20 , 0 , 0 , 0 , date , sum , bytes.length , bytes.length , title.length , 0 ] , [ 4 , 2 , 2 , 2 , 2 , 2 , 4 , 4 , 4 , 2 , 2 ] );
      entries.push( record( [ 0x02014B50 , 20 , 20 , 0 , 0 , 0 , date , sum , bytes.length , bytes.length , title.length , 0 , 0 , 0 , 0 , 0 , at ] , [ 4 , 2 , 2 , 2 , 2 , 2 , 2 , 4 , 4 , 4 , 2 , 2 , 2 , 2 , 2 , 4 , 4 ] ) , title );
      parts.push( header , title , bytes );
      at += header.length + title.length + bytes.length;
    } );
    const size = entries.reduce( ( sum , part ) => sum + part.length , 0 );
    parts.push( ...entries , record( [ 0x06054B50 , 0 , 0 , files.length , files.length , size , at , 0 ] , [ 4 , 2 , 2 , 2 , 2 , 4 , 4 , 2 ] ) );
    const whole = new Uint8Array( parts.reduce( ( sum , part ) => sum + part.length , 0 ) );
    let place = 0;
    parts.forEach( ( part ) => { whole.set( part , place ); place += part.length; } );
    return whole;
  },
};
