"""A module that takes 0.2 s of CPU to import. See children.py."""
import time

END = time.process_time() + 0.2
while time.process_time() < END:
    pass
