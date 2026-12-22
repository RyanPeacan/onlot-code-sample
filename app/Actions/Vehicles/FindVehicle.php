<?php

namespace App\Actions\Vehicles;

use App\Models\Dealership;
use App\Models\Vehicle;

class FindVehicle
{
    /**
     * Find the account's vehicle by VIN across all dealerships, else by the dealership's lot ID.
     *
     * @param  Dealership  $dealership  Where the vehicle is being written up.
     * @param  string|null  $vin  Normalised uppercase VIN.
     * @param  string|null  $lotId  The dealership's stock number.
     * @param  bool  $lock  Lock the VIN match, which also reads rows committed since the transaction's snapshot.
     */
    public function __invoke(Dealership $dealership, ?string $vin, ?string $lotId, bool $lock = false): ?Vehicle
    {
        $accountVehicles = Vehicle::where('account_id', $dealership->account_id);

        if ($vin !== null) {
            $vehicle = (clone $accountVehicles)->where('vin', $vin)->when($lock, fn ($query) => $query->lockForUpdate())->first();

            if ($vehicle !== null) {
                return $vehicle;
            }
        }

        if ($lotId === null) {
            return null;
        }

        // Lots reuse stock numbers, so a lot ID only matches a vehicle whose VIN is unknown or not contradicted.
        return $accountVehicles
            ->where('dealership_id', $dealership->id)
            ->where('lot_id', $lotId)
            ->when($vin !== null, fn ($query) => $query->whereNull('vin'))
            ->latest()
            ->first();
    }
}
