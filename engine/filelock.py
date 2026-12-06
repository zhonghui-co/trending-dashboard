"""Advisory process locks. The OS releases them when the file closes."""
import os
if os.name != "nt":
    from fcntl import flock, LOCK_EX, LOCK_NB, LOCK_SH
else:
    import errno
    import msvcrt
    import time
    LOCK_EX, LOCK_NB, LOCK_SH = 1, 2, 4
    def flock(handle, flags):
        handle.seek(0)
        while True:
            try:
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                return
            except OSError as exc:
                if exc.errno not in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                    raise
                if flags & LOCK_NB:
                    raise BlockingIOError("任务正在运行") from exc
                time.sleep(.2)
