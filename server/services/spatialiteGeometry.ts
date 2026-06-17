import type { Geometry, Position } from "../types/geojson.js";

const spatialiteBodyMarker = 0x7c;

export function parseSpatialiteGeometry(value: unknown): Geometry | undefined {
  if (!Buffer.isBuffer(value)) {
    return undefined;
  }

  const bodyOffset = value.indexOf(spatialiteBodyMarker);
  if (bodyOffset < 0) {
    return undefined;
  }

  const reader = new BinaryReader(value, bodyOffset + 1);
  const geometryType = reader.uint32();

  if (geometryType === 1) {
    return {
      type: "Point",
      coordinates: reader.position()
    };
  }

  if (geometryType === 2) {
    return {
      type: "LineString",
      coordinates: reader.positions()
    };
  }

  if (geometryType === 3) {
    const ringCount = reader.uint32();
    const coordinates: Position[][] = [];
    for (let index = 0; index < ringCount; index += 1) {
      coordinates.push(reader.positions());
    }

    return {
      type: "Polygon",
      coordinates
    };
  }

  return undefined;
}

class BinaryReader {
  constructor(
    private readonly buffer: Buffer,
    private offset: number
  ) {}

  uint32() {
    const value = this.buffer.readUInt32LE(this.offset);
    this.offset += 4;
    return value;
  }

  double() {
    const value = this.buffer.readDoubleLE(this.offset);
    this.offset += 8;
    return value;
  }

  position(): Position {
    return [this.double(), this.double()];
  }

  positions(): Position[] {
    const count = this.uint32();
    const coordinates: Position[] = [];
    for (let index = 0; index < count; index += 1) {
      coordinates.push(this.position());
    }

    return coordinates;
  }
}
