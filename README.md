# OnLot code sample

Excerpts from OnLot, a private app I own for writing up vehicles on dealership lots. The stack is Laravel, MySQL, React and TypeScript. These files are for reading; they do not run without the rest of the app.

## 1. One vehicle per VIN (PHP and MySQL)

**Problem:** two requests could save the same VIN at the same moment and create duplicate vehicles.

- `database/migrations/2026_11_07_120000_make_vehicle_vins_unique_per_account.php` merges existing duplicates into the oldest record, logs every row it removes, then adds a unique index.
- `app/Actions/Vehicles/FindOrCreateVehicle.php` catches the unique index error and retries with a locking read. Under REPEATABLE READ, a plain read may not see the row the other request just saved.
- `app/Actions/Vehicles/FindVehicle.php` holds the matching rule: VIN across the account first, then lot ID at one dealership.
- `tests/Feature/Vehicles/MakeVehicleVinsUniquePerAccountTest.php` covers the merge and the index.

**Trade-off:** rolling back restores the old index but does not split merged vehicles. The removed rows are in the log.

## 2. VIN lookup (REST API)

- `app/Services/VinDecoder.php` calls the free NHTSA service. It has a 5 second timeout, returns blanks on failure so nobody is blocked, and caches only successful results.
- `tests/Feature/Vehicles/VinDecodeTest.php`

## 3. Barcode scanner (TypeScript and React)

- `resources/js/lib/scanned-code.ts` decides whether a code is a VIN, a lot ID or something to ignore. It uses the VIN check digit when a VIN is buried in longer text.
- `resources/js/lib/barcode-scanner.ts` runs the camera and loads the decoder only when needed. Pictures are decoded in the browser and are not uploaded.
- `resources/js/components/scan-button.tsx` is the interface.
- `tests/js/` has the matching tests.
