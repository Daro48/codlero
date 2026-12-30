import random

def die_throw():
  return random.randint(1, 6)

die = die_throw()
print(die)  

n = 1
while n <= 10:
  print(die_throw()) 
  n += 1
  if die_throw() == 6:
    print("You´re gay")