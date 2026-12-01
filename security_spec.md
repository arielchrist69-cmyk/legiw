# LIVEORDER — Security Specification & Invariants

## 1. Data Invariants

1. **Strict Vendor Isolation**: Every document inside `/vendors/{vendorId}` and its subcollections (`products`, `clients`, `orders`, `activities`) belongs exclusively to `vendorId == request.auth.uid` with `request.auth.token.email_verified == true`.
2. **Identity & Immutability**: `ownerId` / `vendorId`, `orderNumber`, and `createdAt` can never be reassigned or forged on create (`request.time`) or update.
3. **Mathematical Integrity on Orders**:
   - `subtotalFcfa == quantity * unitPriceFcfa`
   - `totalAmountFcfa == subtotalFcfa + deliveryFeeFcfa`
   - `amountPaidFcfa >= 0 && amountPaidFcfa <= totalAmountFcfa`
   - `paymentStatus == 'pending'` requires `amountPaidFcfa == 0`
   - `paymentStatus == 'paid'` requires `amountPaidFcfa == totalAmountFcfa`
   - `paymentStatus == 'deposit'` requires `amountPaidFcfa > 0 && amountPaidFcfa <= totalAmountFcfa`
   - `paymentStatus == 'refunded'` requires `amountPaidFcfa == 0`
4. **Atomic Client Consistency**: Creating an order requires `existsAfter()` on `/vendors/{vendorId}/clients/{clientId}` so every order maps to a deduplicated client record.
5. **No Ghost Fields or Oversized Strings**: Every document enforces strict `keys().hasAll(...) && keys().hasOnly(...)` on create and `affectedKeys().hasOnly(...)` on update, plus `.size()` caps on every string and `isValidId()` regex checks on all path IDs.

## 2. Adversarial "Dirty Dozen" Payloads (All Must Yield `PERMISSION_DENIED`)

1. **Cross-Tenant Read**: User B attempts `get(/vendors/USER_A/orders/ord_1)` -> Denied (`request.auth.uid != vendorId`).
2. **Cross-Tenant List**: User B attempts `list(/vendors/USER_A/clients)` -> Denied (`request.auth.uid != vendorId`).
3. **Unverified Email Write**: User with `email_verified: false` attempts to create `/vendors/USER_A/products/prod_1` -> Denied.
4. **Vendor ID Spoofing**: User A creates `/vendors/USER_A/orders/ord_1` with `vendorId: "USER_B"` -> Denied.
5. **Shadow / Ghost Field Injection**: User A creates product with extra `isVerifiedAdmin: true` -> Denied (`keys().hasOnly(...)`).
6. **Client-Side Timestamp Forgery**: User A creates order with `createdAt: 2020-01-01T00:00:00Z` instead of `request.time` -> Denied.
7. **Collection Amount Fraud**: User A creates order with `paymentStatus: "pending"` and `amountPaidFcfa: 50000` -> Denied.
8. **Total Math Tampering**: User A creates order with `quantity: 2, unitPriceFcfa: 5000, deliveryFeeFcfa: 1000, totalAmountFcfa: 500` -> Denied.
9. **Over-Payment Injection**: User A sets `amountPaidFcfa: 999999` exceeding `totalAmountFcfa` -> Denied.
10. **Orphaned Order**: User A creates order referencing non-existent `clientId: "cli_missing"` without creating client in batch -> Denied (`existsAfter()`).
11. **Path ID Poisoning**: User A writes `/vendors/USER_A/products/../../../evil` or 500-char doc ID -> Denied (`isValidId()`).
12. **Immutable Field Mutation**: User A updates `/vendors/USER_A/orders/ord_1` trying to change `orderNumber` or `createdAt` -> Denied (`affectedKeys().hasOnly(...)`).
