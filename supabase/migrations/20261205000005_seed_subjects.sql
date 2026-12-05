-- De negen PPL(A)-vakken. Vakken staan in de tabel en zijn door de
-- beheerder uit te breiden of aan te passen; nergens in de code vast.
insert into public.subjects (code, name, sort_order) values
  (10, 'Luchtvaartwetgeving', 10),
  (20, 'Human Performance (menselijke prestaties en beperkingen)', 20),
  (30, 'Meteorologie', 30),
  (40, 'Communicatie', 40),
  (50, 'Vliegprincipes', 50),
  (60, 'Operationele procedures', 60),
  (70, 'Vluchtprestaties en -planning', 70),
  (80, 'Algemene vliegtuigkennis', 80),
  (90, 'Navigatie', 90)
on conflict (code) do nothing;
