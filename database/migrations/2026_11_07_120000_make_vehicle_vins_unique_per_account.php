<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Merge each account's vehicles that share a VIN into the oldest, then allow each VIN once per account.
     */
    public function up(): void
    {
        DB::transaction(function () {
            // UPPER groups VINs the way MySQL's case-insensitive collation will compare them in the unique index.
            $duplicates = DB::table('vehicles')
                ->whereNotNull('vin')
                ->select('account_id', DB::raw('UPPER(vin) AS vin_key'))
                ->groupBy('account_id', DB::raw('UPPER(vin)'))
                ->havingRaw('COUNT(*) > 1')
                ->get();

            foreach ($duplicates as $duplicate) {
                $this->merge(DB::table('vehicles')
                    ->where('account_id', $duplicate->account_id)
                    ->whereRaw('UPPER(vin) = ?', [$duplicate->vin_key])
                    ->orderBy('created_at')
                    ->orderBy('id')
                    ->get());
            }
        });

        Schema::table('vehicles', function (Blueprint $table) {
            // On MySQL the old index backs account_id's foreign key, so it can only go once the unique one exists.
            $table->unique(['account_id', 'vin']);
            $table->dropIndex(['account_id', 'vin']);
        });
    }

    /**
     * Restore the plain index; merged vehicles stay merged.
     */
    public function down(): void
    {
        Schema::table('vehicles', function (Blueprint $table) {
            $table->index(['account_id', 'vin']);
            $table->dropUnique(['account_id', 'vin']);
        });
    }

    /**
     * @param  Collection<int, stdClass>  $vehicles  Vehicles sharing a VIN, oldest first.
     */
    private function merge(Collection $vehicles): void
    {
        $keeper = $vehicles->shift();
        $copies = $vehicles->reverse();

        $details = [];
        foreach (['lot_id', 'year', 'make', 'model', 'color'] as $column) {
            $details[$column] = $keeper->{$column} ?? $copies->whereNotNull($column)->first()?->{$column};
        }

        Log::info('Merged duplicate vehicles.', [
            'keeper' => $keeper->id,
            'copies' => $copies->map(fn ($copy) => (array) $copy)->values()->all(),
        ]);
        DB::table('vehicles')->where('id', $keeper->id)->update($details);
        DB::table('work_list_items')->whereIn('vehicle_id', $copies->pluck('id'))->update(['vehicle_id' => $keeper->id]);
        DB::table('vehicles')->whereIn('id', $copies->pluck('id'))->delete();
    }
};
