"""Keep the ML service on the CPU's fast cores on Windows.

Windows 11 moves a process that keeps the CPU busy for a few seconds onto the efficiency cores of a hybrid
CPU (automatic power throttling, "EcoQoS"). Measured on a laptop with an Intel i5-1245U (2 performance cores,
8 efficiency cores): embedding one question went from 12 to 36 ms, the whole student handbook from 10 to 26 s,
and every small NumPy call in HNSW became about 5 times slower. It isn't specific to PyTorch: a plain Python
loop is moved too.
"""
import ctypes
import sys
from ctypes import wintypes

PROCESS_POWER_THROTTLING_CURRENT_VERSION = 1
PROCESS_POWER_THROTTLING_EXECUTION_SPEED = 0x1
PROCESS_POWER_THROTTLING_INFORMATION_CLASS = 4  # ProcessPowerThrottling


class _PowerThrottlingState(ctypes.Structure):  # PROCESS_POWER_THROTTLING_STATE
    _fields_ = [("Version", wintypes.ULONG), ("ControlMask", wintypes.ULONG), ("StateMask", wintypes.ULONG)]


def opt_out_of_power_throttling() -> bool:
    """Ask Windows never to throttle this process, through the documented SetProcessInformation API.

    Returns whether it applied. Does nothing on other systems, or on Windows versions without the API.
    """
    if sys.platform != "win32":
        return False
    try:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        kernel32.SetProcessInformation.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
        kernel32.SetProcessInformation.restype = wintypes.BOOL
    except (AttributeError, OSError):
        return False

    # Take control of the execution-speed policy (ControlMask) and turn throttling off for it (StateMask 0)
    state = _PowerThrottlingState(
        PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED, 0
    )
    return bool(
        kernel32.SetProcessInformation(
            kernel32.GetCurrentProcess(),
            PROCESS_POWER_THROTTLING_INFORMATION_CLASS,
            ctypes.byref(state),
            ctypes.sizeof(state),
        )
    )
