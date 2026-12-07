"""Render the multi-resolution Windows icon with the desktop's GDI+ bindings."""

from pathlib import Path
import struct

import clr

clr.AddReference("System.Drawing")
from System.Drawing import Bitmap, Color, Graphics, Pen, Rectangle
from System.Drawing.Drawing2D import GraphicsPath, LinearGradientBrush, LineCap, LineJoin, SmoothingMode
from System.Drawing.Imaging import ImageFormat
from System.IO import MemoryStream


def frame(size):
    bitmap = Bitmap(size, size)
    g = Graphics.FromImage(bitmap)
    g.SmoothingMode = SmoothingMode.AntiAlias
    g.ScaleTransform(size / 128, size / 128)
    shield = GraphicsPath()
    shield.AddBezier(64, 5, 79, 7, 95, 17, 111, 20)
    shield.AddBezier(111, 20, 117, 20, 118, 25, 118, 32)
    shield.AddBezier(118, 32, 118, 75, 105, 103, 69, 122)
    shield.AddBezier(69, 122, 66, 124, 62, 124, 59, 122)
    shield.AddBezier(59, 122, 23, 103, 10, 75, 10, 32)
    shield.AddBezier(10, 32, 10, 25, 11, 20, 17, 20)
    shield.AddBezier(17, 20, 33, 17, 49, 7, 64, 5)
    shield.CloseFigure()
    fill = LinearGradientBrush(Rectangle(0, 0, 128, 128), Color.FromArgb(56, 177, 164),
                               Color.FromArgb(13, 77, 87), 56.0)
    g.FillPath(fill, shield)
    rim = Pen(Color.FromArgb(170, 184, 239, 225), 2.0)
    g.DrawPath(rim, shield)
    stroke = Pen(Color.FromArgb(242, 255, 247), 8.0)
    stroke.StartCap = stroke.EndCap = LineCap.Round
    stroke.LineJoin = LineJoin.Round
    wave = GraphicsPath()
    points = [(29, 65), (46, 65), (55, 44), (67, 82), (78, 57), (85, 65), (99, 65)]
    for a, b in zip(points, points[1:]):
        wave.AddLine(*a, *b)
    g.DrawPath(stroke, wave)
    stream = MemoryStream()
    bitmap.Save(stream, ImageFormat.Png)
    result = bytes(stream.ToArray())
    for obj in (stream, wave, stroke, rim, fill, shield, g, bitmap):
        obj.Dispose()
    return result


if __name__ == "__main__":
    sizes = (16, 20, 24, 32, 40, 48, 64, 128, 256)
    frames = [frame(size) for size in sizes]
    offset = 6 + 16 * len(sizes)
    directory = bytearray(struct.pack("<HHH", 0, 1, len(sizes)))
    for size, data in zip(sizes, frames):
        directory.extend(struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, len(data), offset))
        offset += len(data)
    path = Path(__file__).parent / "assets" / "oncovault.ico"
    path.parent.mkdir(exist_ok=True)
    path.write_bytes(directory + b"".join(frames))
