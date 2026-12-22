import type { Vehicle } from '@/types';

export const VIN_PATTERN = /^[A-HJ-NPR-Z0-9]{17}$/;

export function vehicleName(vehicle: Vehicle): string {
    const name = [vehicle.year, vehicle.make, vehicle.model]
        .filter(Boolean)
        .join(' ');

    if (name) {
        return name;
    }

    return vehicle.lot_id ? `Lot ${vehicle.lot_id}` : `VIN ${vehicle.vin}`;
}
