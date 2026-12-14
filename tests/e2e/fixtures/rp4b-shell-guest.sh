# Guest shell commands for the rp4b sbc-emu Linux Pi slot.
# The host types these into the Pi Console; the BusyBox shell (not the UI)
# reads the next console line into $x and prints a transformed reply.
read x; echo GOT:$x
