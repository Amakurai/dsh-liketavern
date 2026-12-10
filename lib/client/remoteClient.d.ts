export declare const TYPERT_CLIENT_REMOTE: {
    package: string;
    descriptors: {
        id: string;
        service: string;
        namespace: string;
        method: string;
        invocation: {
            kind: "direct";
        };
        parameters: {
            name: string;
            wire: string;
            source: "json";
            codec: {
                mode: "strict";
                typeSymbol: string;
                create: () => {
                    parse: <T>(value: T) => T;
                    safeParse: <T>(value: T) => {
                        success: true;
                        data: T;
                    };
                };
            };
        }[];
        result: {
            mode: "strict";
            typeSymbol: string;
            create: () => {
                parse: <T>(value: T) => T;
                safeParse: <T>(value: T) => {
                    success: true;
                    data: T;
                };
            };
        };
    }[];
};
