# Answers

Run `npm run answers` to calculate these values from the implemented engine.

- **Q1.** B1 7,508 BDT; B2 7,808 BDT; B3 3,623 BDT; B4 4,117 BDT; B5 7,910 BDT; B6 20,444 BDT; total 51,410 BDT.
- **Q2.** Asia/Dhaka: B1 2026-12-30, B2 2026-12-31, B3 2026-12-31, B4 2027-01-01, B5 2027-01-10, B6 2027-01-10. UTC grouping misdates B2 and B4.
- **Q3.** B5 gross 8,025 BDT, early bird 0, subtotal 8,025 BDT. The hold was created exactly at 2027-01-10 00:00 Asia/Dhaka, so `STAGE15` is past its strict cutoff and earns no coupon discount. P2 is 8% of BDT 8,025 = BDT 642; after discount is BDT 7,383; fee BDT 150; VAT is 5% of BDT 7,533 = BDT 376.65; payable rounds from BDT 7,909.65 to BDT 7,910. `npm run answers` prints the computed answer.
- **Q4.** B2 cancels C-3 and C-4 at `2027-01-12T13:00:01Z`. The event starts in 71:59:59, so the 50% tier applies. Each seat's net price is BDT 1,821.60, so the refund is **BDT 1,821.60** total (182,160 poisha).
- **Q5.** VIP 40.00%; GOLD 10.42%; SILVER 6.67% after Q4.
- **Q6.** **4 seats** is the fewest. Sell C-1, C-4, C-7 and C-10, leaving four adjacent free pairs; buying either seat of any pair creates a new lonely seat at a wall or beside a sold seat. With at most 3 sold seats there are at most 4 free runs; 9 free seats force a run of length at least 3. Booking an end seat of that run leaves at least two adjacent free seats, so at least one single-seat booking remains possible.
- **Q7.** `122db64ebf4ce33508c07469890222bfa31bc97269f8592d17cc77e9f5589b88` (printed by `npm run answers`).
