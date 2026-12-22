export declare function sanitizeJsonc(text: string): string;
export declare function parseJsonc(text: string): any;
export interface JsonNode {
    type: "object" | "array" | "value";
    start: number;
    end: number;
    properties?: {
        key: string;
        keyStart: number;
        value: JsonNode;
    }[];
    items?: JsonNode[];
}
export declare function jsoncTree(text: string): JsonNode;
export declare function lineIndent(text: string, offset: number): string;
