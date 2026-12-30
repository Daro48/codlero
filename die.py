import random

def die_throw():
  return random.randint(1, 6)

def Name(name: str, lname: str):
  return f"Hello {name} {lname}"

die = die_throw()
print(die)  

name = input("Enter name: ")
lname = input("Enter lname: ")

print(Name(name, lname))

n = 1
while n <= 10:
  print(die_throw()) 
  n += 1
  if die_throw() == 6:
    print("You´re gay")
