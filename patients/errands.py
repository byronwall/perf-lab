"""Who waits for a command: this program does once, and each of its five checks does four times. `python errands.py`.

The checks run one after the other. Each asks a slow helper (`sleep`) for a price, four times. So most of the waits for the helper are in the checks,
and less work in the code of this program saves none of them. It also asks twice for a price that is there at once: that is too short for the list.
"""
import subprocess
import sys


def ask(seconds):
    subprocess.run(['sleep', seconds], check=True)


def check():
    for _ in range(4):
        ask('0.03')


def main():
    subprocess.run(['sleep', '0.15'], check=True)
    for _ in range(2):
        subprocess.run(['sleep', '0'], check=True)
    for shop in ('north', 'south', 'east', 'west', 'harbour'):
        subprocess.run([sys.executable, __file__, 'check', shop], check=True)


if __name__ == '__main__':
    check() if sys.argv[1:2] == ['check'] else main()
