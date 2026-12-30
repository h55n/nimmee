# Uploaded workbook workflow (synthetic local fixture)

This fixture joins the reviewed native selected file intake with the existing read-only workbook grid. Start it in the trusted local test harness. The file picker accepts text or JSON up to 1 MiB; only complete valid JSON display workbooks of 1 to 8,192 bytes may open. No XLSX parsing, formula execution, provider request, message attachment or clipboard write is provided.

The upload receipt stays inside the host. Explicit Open uses the current exact reviewed receipt and independent selection/read/preview permission. The workbook loader is tied to one selected generation. New uploads, close, revocation and native store restart retire the selection. A lost upload response can be checked against the exact review without a write; an unknown response does not justify retry. Host receipt observations are not persisted across restart.

Run the native integration test with Node 24.24.0:

- node --test apps/local/uploaded-workbook-workflow/integration.test.ts
- Set PLAYWRIGHT_MODULE and CHROMIUM_PATH to independently installed sandbox-capable tools, then run node apps/local/uploaded-workbook-workflow/browser.mjs.

This is a synthetic fixture, not a production authentication, attachment, file-delivery, or workbook export surface.
