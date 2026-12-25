/** Use the same explicit office executable override as the host document worker. */
export const fixtureSoffice=process.env.BUTLER_SOFFICE_PATH??(process.platform==='darwin'?'/Applications/LibreOffice.app/Contents/MacOS/soffice':'soffice');
