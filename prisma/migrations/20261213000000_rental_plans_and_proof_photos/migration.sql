-- Rental plans (24HR / 12HR / CUSTOM) on bookings
ALTER TABLE "Booking" ADD COLUMN "rentalPlan" TEXT NOT NULL DEFAULT '24HR';
ALTER TABLE "Booking" ADD COLUMN "planUnits" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Booking" ADD COLUMN "customAmount" DOUBLE PRECISION;

-- Open bookings made before plans existed: size the 24HR plan to the
-- expected return they were booked with, so their bill stays the same.
UPDATE "Booking"
SET "planUnits" = GREATEST(1, CEIL(EXTRACT(EPOCH FROM ("expectedReturnAt" - "pickupAt")) / 86400.0)::INTEGER)
WHERE "expectedReturnAt" IS NOT NULL AND "status" IN ('BOOKED', 'ACTIVE');

-- 12-hour plan price per car
ALTER TABLE "VehiclePricing" ADD COLUMN "halfDayRate" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- Proof photos the customer details were read from
ALTER TABLE "Customer" ADD COLUMN "licenceFrontUrl" TEXT;
ALTER TABLE "Customer" ADD COLUMN "licenceBackUrl" TEXT;
ALTER TABLE "Customer" ADD COLUMN "idProofFrontUrl" TEXT;
ALTER TABLE "Customer" ADD COLUMN "idProofBackUrl" TEXT;
